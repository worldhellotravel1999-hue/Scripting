import { AbortController, type AbortSignal } from "scripting"
import type { TranslationRequest } from "./types"
import { loadPreferences } from "./preferences"
import { detectedAutoSourceLanguage, stableAutoSource } from "./source-language"
import {
  createSystemTranslationEngine,
  InstalledTranslationUnavailableError,
  SystemTranslationWaitError,
} from "./system_engine"
import {
  GOOGLE_CHUNK_LENGTH,
  isGoogleEngineAvailable,
  markGoogleEngineBlocked,
  translateGoogleChunk,
} from "./google_engine"
import { queueSystemTranslationCache, readSystemTranslationCacheEntry } from "./system-cache"
import { safeTimeout } from "./guarded"

const SYSTEM_CHUNK_LENGTH = 900
const MAX_BATCH_PARTS = 4
const CACHE_TTL = 30 * 60 * 1000
const CACHE_LIMIT = 80
const GOOGLE_CONCURRENCY = 6
/** 流式进度最小回报间隔：首片立即上屏，后续合并，收尾仍回报一次完整译文。 */
const PROGRESS_THROTTLE_MS = 70
/** 谷歌组错位退回逐行时的组内并发度；全局谷歌请求另由信号量封顶 ≤6。 */
const GOOGLE_FALLBACK_GROUP_CONCURRENCY = 4
/**
 * 轻量信号量：槽位在唤醒等待者时直接移交（不先减计数再让等待者加），
 * 避免同步插入的新任务与微任务里的等待者同时抢同一个空位导致超限。
 */
function createSemaphore(limit: number) {
  let active = 0
  const waiters: Array<() => void> = []
  async function run<T>(task: () => Promise<T>): Promise<T> {
    if (active >= limit) {
      await new Promise<void>((resolve) => { waiters.push(resolve) })
    } else {
      active += 1
    }
    try {
      return await task()
    } finally {
      const next = waiters.shift()
      if (next) next()
      else active -= 1
    }
  }
  return { run }
}

/**
 * 节流进度回报器：单调值由调用方维护，这里只负责「首次立即、窗口内合并」。
 * stop() 后任何迟到任务或尾随定时器都不会再触发回调；最终完整译文由外层统一回报。
 */
function createProgressReporter(
  onProgress?: (value: string) => void,
  throttleMs = PROGRESS_THROTTLE_MS,
) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let pendingValue = ""
  let lastValue = ""
  let lastEmitAt = 0
  let stopped = false
  const clearTimer = () => {
    if (timer !== undefined) {
      try { clearTimeout(timer) } catch {}
      timer = undefined
    }
  }
  const emitNow = (value: string) => {
    if (!value || value === lastValue) return
    lastValue = value
    lastEmitAt = Date.now()
    try { onProgress?.(value) } catch {}
  }
  const report = (value: string) => {
    if (stopped || !value || value === lastValue) return
    const elapsed = Date.now() - lastEmitAt
    if (lastEmitAt === 0 || elapsed >= throttleMs) {
      clearTimer()
      pendingValue = ""
      emitNow(value)
      return
    }
    pendingValue = value
    if (timer !== undefined) return
    const delay = Math.max(1, throttleMs - elapsed)
    timer = safeTimeout(() => {
      timer = undefined
      if (stopped) return
      const next = pendingValue
      pendingValue = ""
      if (next) emitNow(next)
    }, delay)
  }
  const stop = () => {
    stopped = true
    pendingValue = ""
    clearTimer()
  }
  return { report, stop }
}
/**
 * 谷歌快路径整体限时：多分片长文本弱网下不再逐片叠加等待。
 * 单个分片本身已有 2 秒超时，断网时第一轮就会失败；这里的整体上限只是
 * 防止分词/调度异常时无限等待，不能压到多轮并发分片都跑不完的程度，
 * 否则健康但偏慢的网络会被过早放弃、退回慢得多的串行原生翻译。
 */
const GOOGLE_FAST_PATH_TIMEOUT_MS = 5000
/**
 * 截图多行翻译里，系统原生批量的「起跑延迟」。
 *
 * 谷歌健康时实测 0.6~1.4 秒返回全部行，此时不必白起一次原生会话
 * （原生 Translation 无法取消，会一直占全局并发槽）；但谷歌被限流/弱网时
 * 旧实现是**串行**等完 5 秒整体超时再开始原生，实测 20 行要 7~10 秒。
 * 给谷歌 1.5 秒先手（略大于健康网络的最慢实测 1.376s），之后无论它是否
 * 结束都并行开原生，先到先得，既保住健康网络的纯网络快路径，
 * 也把坏网络从「5s + 7s」压到 ~7s 内。
 */
const NATIVE_HEAD_START_MS = 1500

type EngineKind = "google" | "system"
type RaceResult = { value: string; engine: EngineKind }

const cache = new Map<string, { value: string; timestamp: number; engine: EngineKind }>()
/** 在途任务：预热的谷歌单引擎任务或卡片的双引擎竞速任务，同 key 调用方可共享。 */
const inFlight = new Map<string, Promise<RaceResult>>()

export type TranslateTextOptions = {
  sourceLanguageCode?: string
  targetLanguageCode?: string
  translationHost?: Translation
  priority?: number
  /** 长更新说明逐段调用批量接口，避免整篇 batch 卡住。 */
  preferSequential?: boolean
  /** 默认辅助自动识别；显式 false 可保留系统原生检测。 */
  stabilizeAutoSource?: boolean
  /** 系统 Translate 页面中，即使旧源语言选错，也按当前输入纠正。 */
  autoCorrectSourceLanguage?: boolean
  /**
   * 引擎选择：默认 "race"（谷歌快路径与系统 Translation 并行竞速）；
   * "system" 默认只走系统 Translation，完全不请求谷歌。
   */
  engineMode?: "race" | "system"
  /**
   * 仅对 engineMode="system" 生效：允许谷歌快路径与系统引擎竞速/兜底。
   * 系统翻译面板用它修正纯系统冷启动 1.5–3s 的首翻延迟；缓存仍写
   * system_only 命名空间与跨进程缓存。installedOnly 预热永远不受它影响。
   */
  allowGoogle?: boolean
  /** 系统扩展：优先走已安装语言的无 UI 翻译，失败回退宿主 Translation。 */
  preferInstalled?: boolean
  /** 预热：只允许已安装语言路径，失败直接结束，不在界面外触发下载提示。 */
  installedOnly?: boolean
  /** 自动识别成功后通知界面当前原文语言；不写入持久化偏好。 */
  onSourceLanguageDetected?: (languageCode: string) => void
  onProgress?: (value: string) => void
  /** 翻译完成后回报实际使用的引擎与耗时（系统翻译界面诊断用）。 */
  onEngineResolved?: (info: { engine: EngineKind; durationMs: number }) => void
  /** 部分行未拿到译文、已回退原文时回报（截图结果页用）。 */
  onPartialFailure?: (missing: number, total: number) => void
  isCancelled?: () => boolean
}

function throwIfCancelled(request: { isCancelled?: () => boolean }) {
  if (request.isCancelled?.()) throw new Error("翻译任务已取消。")
}

function reportEngine(
  options: TranslateTextOptions,
  startedAt: number,
  engine: EngineKind,
) {
  try {
    options.onEngineResolved?.({ engine, durationMs: Date.now() - startedAt })
  } catch {}
}

function normalize(value: unknown) {
  return String(value ?? "").trim()
}

function chunkBoundary(text: string, limit: number) {
  const threshold = Math.floor(limit * 0.55)
  const paragraph = text.lastIndexOf("\n\n", limit)
  if (paragraph >= threshold) return paragraph + 2

  const line = text.lastIndexOf("\n", limit)
  if (line >= threshold) return line + 1

  const candidates = [
    text.lastIndexOf("。", limit),
    text.lastIndexOf("！", limit),
    text.lastIndexOf("？", limit),
    text.lastIndexOf(".", limit),
    text.lastIndexOf("!", limit),
    text.lastIndexOf("?", limit),
    text.lastIndexOf("；", limit),
    text.lastIndexOf(";", limit),
    text.lastIndexOf("，", limit),
    text.lastIndexOf(",", limit),
    text.lastIndexOf(" ", limit),
  ]
  const boundary = candidates.find((index) => index >= threshold)
  return boundary && boundary > 0 ? boundary + 1 : limit
}

function splitTranslationText(text: string, maxLength = SYSTEM_CHUNK_LENGTH) {
  const chunks: string[] = []
  let remaining = text
  while (remaining.length > maxLength) {
    const boundary = chunkBoundary(remaining, maxLength)
    chunks.push(remaining.slice(0, boundary))
    remaining = remaining.slice(boundary)
  }
  if (remaining) chunks.push(remaining)
  return chunks
}

function cacheKey(request: TranslationRequest, engineTag = "system_translation") {
  return JSON.stringify({
    text: request.sourceText,
    source: request.sourceLanguageCode,
    target: request.targetLanguageCode,
    engine: engineTag,
  })
}

async function runGoogleFastPath(
  request: TranslationRequest,
  onProgress?: (value: string) => void,
  timeoutMs = GOOGLE_FAST_PATH_TIMEOUT_MS,
  parentSignal?: AbortSignal,
): Promise<string> {
  // 谷歌免费网页接口（移植自 App Store工具）：网络请求可并发，速度远快于系统原生串行翻译。
  // 任何失败直接抛出，由竞速器交给并行中的系统引擎收尾（不再串行等待）。
  const sourceLanguage = request.sourceLanguageCode === "auto"
    ? undefined
    : request.sourceLanguageCode
  const parts = splitTranslationText(request.sourceText, GOOGLE_CHUNK_LENGTH)
  const partsCount = parts.length
  const results: string[] = new Array(partsCount).fill("")
  const failures: unknown[] = []
  let nextIndex = 0
  let donePrefix = 0
  let prefixText = ""
  const progress = createProgressReporter(onProgress)
  const controller = new AbortController()
  const cancelFromParent = () => controller.abort(parentSignal?.reason)
  if (parentSignal?.aborted) cancelFromParent()
  else parentSignal?.addEventListener("abort", cancelFromParent)
  let cancellationCheck: ReturnType<typeof setTimeout> | undefined
  const checkCancellation = () => {
    try {
      if (request.isCancelled?.()) {
        controller.abort(new Error("翻译任务已取消。"))
        return
      }
    } catch {
      // isCancelled 是调用方注入的闭包，抛错时视为「未取消」并停止轮询：
      // 定时器回调里的同步异常会终止整个脚本，绝不能让轮询路径裸抛。
      return
    }
    if (!controller.signal.aborted) cancellationCheck = safeTimeout(checkCancellation, 100)
  }
  if (typeof request.isCancelled === "function") checkCancellation()
  const worker = async () => {
    while (!controller.signal.aborted) {
      const index = nextIndex
      nextIndex += 1
      if (index >= partsCount) return
      try {
        results[index] = await translateGoogleChunk(parts[index], sourceLanguage, request.targetLanguageCode, controller.signal)
        throwIfCancelled(request)
        // 以「第一个连续完成前缀」汇报进度：游标只前进不回头，
        // 每次只把新落定的那段拼到前缀串上，不再 slice(0, done).join("")。
        while (donePrefix < partsCount && results[donePrefix]) {
          prefixText += results[donePrefix]
          donePrefix += 1
        }
        if (donePrefix > 0) progress.report(prefixText)
      } catch (error) {
        if (request.isCancelled?.() || controller.signal.aborted) throw error
        failures.push(error)
        // A failed chunk makes this fast path unusable. Abort active requests
        // and stop workers from dispatching more chunks before system fallback.
        controller.abort(error)
        return
      }
    }
  }
  let fastPathTimer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      Promise.all(Array.from({ length: Math.min(GOOGLE_CONCURRENCY, partsCount) }, worker)),
      new Promise<never>((_, reject) => {
        fastPathTimer = safeTimeout(() => {
          const error = new Error("Google 翻译请求超时。")
          try {
            controller.abort(error)
          } finally {
            // abort 若意外同步抛错，也必须保证 reject 执行，否则竞速可能挂起。
            reject(error)
          }
        }, timeoutMs)
      }),
    ])
  } catch (error) {
    // Cancellation is not an engine failure. Aborting the controller prevents
    // background chunk requests from being dispatched after this attempt.
    if (!request.isCancelled?.() && !parentSignal?.aborted) {
      // If at least one chunk already came back, the network/endpoint works and
      // only this attempt was slow. Cooling Google down for two minutes here
      // would silently push every later long text onto the slow serial native
      // path, which feels like "translation got slower".
      const progressed = results.some((value) => !!value)
      if (!progressed) markGoogleEngineBlocked()
    }
    throw error
  } finally {
    progress.stop()
    if (fastPathTimer !== undefined) clearTimeout(fastPathTimer)
    if (cancellationCheck !== undefined) clearTimeout(cancellationCheck)
    parentSignal?.removeEventListener("abort", cancelFromParent)
    if (!controller.signal.aborted) controller.abort()
  }
  throwIfCancelled(request)
  if (failures.length > 0) {
    // Same rule as the timeout path: a partial success means the endpoint is
    // reachable. Blocking it for two minutes here would turn one slow chunk
    // into two minutes of serial native fallback for every long text.
    const progressed = results.some((value) => !!value)
    if (!progressed) markGoogleEngineBlocked()
    throw failures[0] instanceof Error ? failures[0] : new Error("Google 翻译失败。")
  }
  const combined = results.join("").trim()
  if (!combined) throw new Error("Google 翻译没有返回可用译文。")
  return combined
}

/**
 * 双引擎并行竞速：谁先成功用谁。
 * - 两个 Promise 都挂了处理函数，落败方的迟到拒绝不会成为未处理拒绝；
 * - 全部失败时优先抛系统引擎的错误，保持旧版「谷歌失败后由系统收尾」
 *   的报错语义（语言提示/下载超时等关键信息在系统错误里）。
 */
function firstSuccess(tasks: Array<{ engine: EngineKind; task: Promise<string> }>): Promise<RaceResult> {
  return new Promise<RaceResult>((resolve, reject) => {
    let remaining = tasks.length
    let lastError: unknown
    let systemError: unknown
    for (const { engine, task } of tasks) {
      task.then(
        (value) => resolve({ value, engine }),
        (error) => {
          if (engine === "system") systemError = error
          lastError = error
          remaining -= 1
          if (remaining === 0) reject(systemError !== undefined ? systemError : lastError)
        },
      )
    }
  })
}

/**
 * 短文本双引擎竞速，长文本先走谷歌，失败才启动原生翻译：
 * - 谷歌健康时不创建长文本原生会话；
 * - 谷歌被限流/弱网时最多等待快路径整体 5 秒，再逐段走系统；
 * - 谷歌冷却期直接逐段走系统。
 * 进度回报同一时刻只属于一个引擎（优先谷歌，谷歌失败后交给系统），
 * 竞速结束后迟到的进度一律静默，不会覆盖已返回的完整译文。
 */
async function runEngineRace(
  request: TranslationRequest,
  options: TranslateTextOptions,
): Promise<RaceResult> {
  let finished = false
  const googleAvailable = isGoogleEngineAvailable()
  let progressOwner: EngineKind = googleAvailable ? "google" : "system"
  const emit = (owner: EngineKind, value: string) => {
    if (finished || progressOwner !== owner || !value) return
    try { options.onProgress?.(value) } catch {}
  }
  const googleController = new AbortController()
  const systemController = new AbortController()
  const systemRequest: TranslationRequest = {
    ...request,
    isCancelled: () => request.isCancelled?.() === true || systemController.signal.aborted,
  }

  // Long descriptions keep the Google-only fast path (no speculative native
  // session), so a healthy Google answer stays a single round of parallel
  // requests. Dead networks fail on the 2s per-chunk timeout instead of
  // stacking the whole overall budget.
  if (googleAvailable && request.sourceText.length > SYSTEM_CHUNK_LENGTH) {
    try {
      const value = await runGoogleFastPath(
        request,
        (partial) => emit("google", partial),
        GOOGLE_FAST_PATH_TIMEOUT_MS,
        googleController.signal,
      )
      finished = true
      throwIfCancelled(request)
      return { value, engine: "google" }
    } catch (error) {
      if (request.isCancelled?.()) {
        finished = true
        throw error
      }
      progressOwner = "system"
    }
    try {
      const value = await runSystemEngine(systemRequest, options.translationHost, (partial) => emit("system", partial))
      finished = true
      throwIfCancelled(request)
      return { value, engine: "system" }
    } catch (error) {
      finished = true
      throw error
    }
  }

  const tasks: Array<{ engine: EngineKind; task: Promise<string> }> = []
  if (googleAvailable) {
    const googleTask = runGoogleFastPath(
      request,
      (value) => emit("google", value),
      GOOGLE_FAST_PATH_TIMEOUT_MS,
      googleController.signal,
    )
    googleTask.catch(() => {
      if (!finished && progressOwner === "google") progressOwner = "system"
    })
    tasks.push({ engine: "google", task: googleTask })
  }
  tasks.push({
    engine: "system",
    task: runSystemEngine(systemRequest, options.translationHost, (value) => emit("system", value)),
  })
  try {
    const winner = await firstSuccess(tasks)
    finished = true
    if (winner.engine === "google") systemController.abort()
    else googleController.abort()
    throwIfCancelled(request)
    return winner
  } catch (error) {
    finished = true
    googleController.abort()
    systemController.abort()
    throw error
  }
}

function storeCache(key: string, value: string, engine: EngineKind) {
  cache.set(key, { value, timestamp: Date.now(), engine })
  while (cache.size > CACHE_LIMIT) {
    const first = cache.keys().next().value
    if (!first) break
    cache.delete(first)
  }
}

/**
 * 系统批量执行器：系统翻译扩展优先走「已安装语言」的无 UI 批量，
 * 语言包未安装/系统过旧时自动回退宿主 Translation（可弹下载提示）。
 * 其他管线不设置 preferInstalled，行为与旧版完全一致。
 */
async function runSystemBatch(
  request: TranslationRequest,
  texts: string[],
  translationHost?: Translation,
): Promise<string> {
  const engine = createSystemTranslationEngine(translationHost)
  if (request.preferInstalled && request.sourceLanguageCode !== "auto") {
    try {
      const result = await engine.translateInstalledBatch(request, texts)
      return normalize(result.translatedText)
    } catch (error) {
      throwIfCancelled(request)
      if (request.installedOnly || error instanceof SystemTranslationWaitError) throw error
      // 已安装语言失败（最常见：语言包未下载）→ 回退宿主路径。
    }
  } else if (request.installedOnly) {
    throw new InstalledTranslationUnavailableError("已安装语言翻译需要明确的原文语言。")
  }
  const result = await engine.translateBatch(request, texts)
  return normalize(result.translatedText)
}

async function translateWithRetry(
  request: TranslationRequest,
  translationHost?: Translation,
) {
  // 第二道防线：installedOnly 请求绝不允许落到宿主单条 translate（无 UI 环境下
  // 它可能长时间挂起并独占宿主并发槽）。
  if (request.installedOnly) {
    throw new InstalledTranslationUnavailableError("已安装语言翻译不可用，未回退宿主。")
  }
  let lastError: unknown
  for (let attempt = 0; attempt < 2; attempt += 1) {
    throwIfCancelled(request)
    try {
      const result = await createSystemTranslationEngine(translationHost).translate(request)
      throwIfCancelled(request)
      return result
    } catch (error) {
      throwIfCancelled(request)
      if (error instanceof SystemTranslationWaitError) throw error
      lastError = error
      if (attempt === 1) break
      await new Promise<void>((resolve) => setTimeout(resolve, 350))
    }
  }
  throw lastError instanceof Error ? lastError : new Error("系统翻译失败。")
}

async function translateBatchWithRetry(
  request: TranslationRequest,
  texts: string[],
  translationHost?: Translation,
): Promise<string> {
  let lastError: unknown
  for (let attempt = 0; attempt < 2; attempt += 1) {
    throwIfCancelled(request)
    try {
      const value = await runSystemBatch(request, texts, translationHost)
      throwIfCancelled(request)
      if (!value) throw new Error("系统批量翻译没有返回可用译文。")
      return value
    } catch (error) {
      throwIfCancelled(request)
      if (error instanceof SystemTranslationWaitError) throw error
      lastError = error
      if (attempt === 1) break
      await new Promise<void>((resolve) => setTimeout(resolve, 300))
    }
  }
  throw lastError instanceof Error ? lastError : new Error("系统批量翻译失败。")
}

async function translatePartWithBatchRetry(
  request: TranslationRequest,
  part: string,
  translationHost?: Translation,
) {
  // Passing one chunk at a time keeps the native batch request small while
  // retaining the more reliable batch path used by App Store content.
  return translateBatchWithRetry({ ...request, sourceText: part }, [part], translationHost)
}

async function translateGroupWithBatchRetry(
  request: TranslationRequest,
  group: string[],
  translationHost?: Translation,
): Promise<string> {
  // 一批最多 MAX_BATCH_PARTS 片，与短文本整篇 batch 同量级，不会卡住原生会话。
  return translateBatchWithRetry(request, group, translationHost)
}

/**
 * 单片系统翻译：批量 → 单条 → 对半递归，均保留 SystemTranslationWaitError
 * 的终态语义。长文本串行路径与分布式分片共用。
 */
async function translatePartWithFallback(
  request: TranslationRequest,
  part: string,
  translationHost?: Translation,
): Promise<string> {
  try {
    return await translatePartWithBatchRetry({ ...request, sourceText: part }, part, translationHost)
  } catch (batchError) {
    throwIfCancelled(request)
    if (batchError instanceof SystemTranslationWaitError) throw batchError
    // installedOnly：批量失败到此为止，不再尝试单条/对半回退。
    if (request.installedOnly) {
      throw batchError instanceof InstalledTranslationUnavailableError
        ? batchError
        : new InstalledTranslationUnavailableError(
          batchError instanceof Error ? batchError.message : "已安装语言翻译不可用。",
        )
    }
    try {
      const result = await translateWithRetry(
        { ...request, sourceText: part },
        translationHost,
      )
      throwIfCancelled(request)
      const value = normalize(result.translatedText)
      if (!value) throw new Error("系统翻译没有返回可用译文。")
      return value
    } catch (singleError) {
      throwIfCancelled(request)
      if (singleError instanceof SystemTranslationWaitError) throw singleError
      // A failed chunk can still be recovered by recursively reducing its
      // size. Progress is reported only by the outer loop so recursive
      // retries never duplicate already-rendered text.
      if (part.length > 300) {
        const halves = splitTranslationText(part, Math.ceil(part.length / 2))
        if (halves.length > 1) {
          const values: string[] = []
          for (const half of halves) values.push(await translatePartWithFallback(request, half, translationHost))
          return values.join("")
        }
      }
      throw singleError || batchError
    }
  }
}

const SYSTEM_DISTRIBUTED_LANES = 2

/**
 * 系统翻译扩展的分布式分片：
 * - 长文本按 ~900 字切块，2 条通道流水提交，块完成即按顺序回填并回报进度；
 * - 每块优先 translateInstalledBatch（无宿主 UI、可并发），失败/语言包未安装
 *   自动回退宿主 Translation；
 * - 只回报连续前缀，乱序完成的块不会让界面闪回。
 * 其他管线不进入本函数。
 */
async function runDistributedSystemEngine(
  request: TranslationRequest,
  parts: string[],
  translationHost?: Translation,
  onProgress?: (value: string) => void,
): Promise<string> {
  throwIfCancelled(request)
  const results = new Array<string>(parts.length).fill("")
  let nextIndex = 0
  let fatal: unknown
  let stopped = false
  let installedAvailable = request.preferInstalled === true && request.sourceLanguageCode !== "auto"
  const lanes = Math.min(SYSTEM_DISTRIBUTED_LANES, parts.length)
  let reportedEnd = 0
  let reportedText = ""

  const reportProgress = () => {
    let end = reportedEnd
    while (end < parts.length && results[end]) end += 1
    if (end > reportedEnd) {
      for (let i = reportedEnd; i < end; i += 1) reportedText += results[i]
      reportedEnd = end
      try { onProgress?.(reportedText) } catch {}
    }
  }

  const translatePart = async (part: string): Promise<string> => {
    if (installedAvailable) {
      try {
        const result = await createSystemTranslationEngine(translationHost)
          .translateInstalledBatch({ ...request, sourceText: part }, [part])
        return normalize(result.translatedText)
      } catch (error) {
        throwIfCancelled(request)
        if (request.installedOnly || error instanceof SystemTranslationWaitError) throw error
        // 语言包未安装/系统不支持：本进程后续块直接走宿主，避免每块白试一次。
        installedAvailable = false
      }
    }
    return await translatePartWithFallback(
      { ...request, sourceText: part, preferInstalled: false },
      part,
      translationHost,
    )
  }

  const worker = async () => {
    while (!stopped) {
      throwIfCancelled(request)
      const index = nextIndex
      nextIndex += 1
      if (index >= parts.length) return
      try {
        const value = await translatePart(parts[index])
        throwIfCancelled(request)
        results[index] = value
        reportProgress()
      } catch (error) {
        stopped = true
        fatal = error
        return
      }
    }
  }

  await Promise.all(Array.from({ length: lanes }, () => worker()))
  throwIfCancelled(request)
  if (fatal !== undefined) throw fatal
  const combined = results.join("").trim()
  if (!combined) throw new Error("系统翻译没有返回可用译文。")
  return combined
}

/**
 * installedOnly 专属执行器（预热专用）：只允许 translateInstalledBatch——
 * 无宿主 UI、不需要下载提示、可并发。任何失败（语言包未安装、源语言不明确、
 * 系统不支持）立即抛出 InstalledTranslationUnavailableError，**绝不回退宿主
 * Translation**：宿主在分享扩展冷启动阶段实测单次调用可挂 20s 以上，而且它
 * 独占全局宿主并发槽（1），会把紧接着的卡片首翻一起堵住，用户看到的就是
 * 「第一次翻译要等十几秒，第二次忽然正常」。
 *
 * 分片只串行提交（预热文本很短）；进度只回报已完成的连续前缀。
 */
async function runInstalledOnlyEngine(
  request: TranslationRequest,
  translationHost?: Translation,
  onProgress?: (value: string) => void,
): Promise<string> {
  throwIfCancelled(request)
  if (request.sourceLanguageCode === "auto") {
    throw new InstalledTranslationUnavailableError("已安装语言翻译需要明确的原文语言。")
  }
  const parts = splitTranslationText(request.sourceText)
  const values: string[] = []
  let prefixText = ""
  for (const part of parts) {
    throwIfCancelled(request)
    let value = ""
    try {
      const result = await createSystemTranslationEngine(translationHost)
        .translateInstalledBatch({ ...request, sourceText: part }, [part])
      value = normalize(result.translatedText)
    } catch (error) {
      throwIfCancelled(request)
      if (error instanceof SystemTranslationWaitError) throw error
      throw error instanceof InstalledTranslationUnavailableError
        ? error
        : new InstalledTranslationUnavailableError(
          error instanceof Error ? error.message : "已安装语言翻译不可用。",
        )
    }
    if (!value) throw new InstalledTranslationUnavailableError("系统批量翻译返回了空译文。")
    values.push(value)
    prefixText += value
    try { onProgress?.(prefixText) } catch {}
  }
  const combined = values.join("").trim()
  if (!combined) throw new InstalledTranslationUnavailableError("系统翻译没有返回可用译文。")
  return combined
}

/**
 * 系统引擎整篇翻译（纯执行器）：缓存与在途共享已上移到 translateText 的竞速
 * 编排层，这里只负责分片、整篇 batch 快路径与分组/逐片回退。与谷歌快路径
 * 短文本可与谷歌并行；长文本仅在谷歌失败后启动原生 Translation。
 */
async function runSystemEngine(
  request: TranslationRequest,
  translationHost?: Translation,
  onProgress?: (value: string) => void,
) {
  throwIfCancelled(request)
  // installedOnly 是硬闸：只走无 UI 的已安装语言批量，绝不落到宿主回退链
  // （宿主 translate/translateBatch 会弹语言下载提示或长时间挂起）。
  if (request.installedOnly) {
    return await runInstalledOnlyEngine(request, translationHost, onProgress)
  }
  const parts = splitTranslationText(request.sourceText)
  if (request.preferInstalled && request.sourceLanguageCode !== "auto" && parts.length > 1) {
    return await runDistributedSystemEngine(request, parts, translationHost, onProgress)
  }
  const useSequential = parts.length > 1 && (
    request.preferSequential === true || request.sourceText.length > SYSTEM_CHUNK_LENGTH
  )
  const task = (async () => {
    let lastError: unknown

    if (!useSequential) {
      try {
        return await translateBatchWithRetry(request, parts, translationHost)
      } catch (error) {
        lastError = error
      }
    }

    // Long text sends one chunk per native request. Failed chunks can fall
    // back to smaller requests; only the outer loop reports progress.
    try {
      throwIfCancelled(request)
      const translated: string[] = []
      const groupSize = useSequential ? 1 : MAX_BATCH_PARTS
      const groups: string[][] = []
      for (let index = 0; index < parts.length; index += groupSize) {
        groups.push(parts.slice(index, index + groupSize))
      }
      let prefixText = ""
      for (const group of groups) {
        throwIfCancelled(request)
        try {
          const groupValue = await translateGroupWithBatchRetry(request, group, translationHost)
          translated.push(groupValue)
          prefixText += groupValue
          onProgress?.(prefixText)
        } catch (groupError) {
          throwIfCancelled(request)
          if (groupError instanceof SystemTranslationWaitError) throw groupError
          // 该批整体失败：逐片回退（含对半重试），尽量保住已完成内容。
          for (const part of group) {
            throwIfCancelled(request)
            const partValue = await translatePartWithFallback(request, part, translationHost)
            translated.push(partValue)
            prefixText += partValue
            onProgress?.(prefixText)
          }
        }
      }
      throwIfCancelled(request)
      const combined = translated.join("").trim()
      if (!combined) throw new Error("系统翻译没有返回可用译文。")
      return combined
    } catch (fallbackError) {
      throwIfCancelled(request)
      lastError = fallbackError
    }

    throw lastError instanceof Error ? lastError : new Error("系统翻译失败。")
  })()

  return await task
}

export async function translateText(text: string, options: TranslateTextOptions = {}) {
  const startedAt = Date.now()
  throwIfCancelled(options)
  const sourceText = normalize(text)
  if (!sourceText) return ""

  const preferences = loadPreferences()
  const selectedSource = options.sourceLanguageCode ?? preferences.defaultSourceLanguageCode
  const targetLanguageCode = options.targetLanguageCode ?? preferences.defaultTargetLanguageCode
  // Resolve before splitting, cache-key creation, or native queue acquisition.
  // Ordinary Translate and App Store share the conservative resolver. The
  // system Translate panel may additionally opt into correcting a stale
  // explicit source choice; manual selection remains authoritative elsewhere.
  const autoDetectionEnabled = options.stabilizeAutoSource !== false
    && (selectedSource === "auto" || options.autoCorrectSourceLanguage === true)
  const autoDetectedLanguage = autoDetectionEnabled
    ? detectedAutoSourceLanguage(sourceText)
    : undefined
  // This is a display-only notification. Never persist it as the user's
  // default source language, and do not let a UI callback break translation.
  if (autoDetectedLanguage) {
    try { options.onSourceLanguageDetected?.(autoDetectedLanguage) } catch {}
  }
  const detectedSource = autoDetectionEnabled
    ? (options.autoCorrectSourceLanguage === true
      ? autoDetectedLanguage
      : stableAutoSource(sourceText, targetLanguageCode))
    : undefined
  const request: TranslationRequest = {
    sourceText,
    sourceLanguageCode: detectedSource ?? selectedSource,
    targetLanguageCode,
    priority: options.priority,
    preferSequential: options.preferSequential ?? sourceText.length > SYSTEM_CHUNK_LENGTH,
    preferInstalled: options.engineMode === "system" || options.preferInstalled === true,
    installedOnly: options.installedOnly === true,
    isCancelled: options.isCancelled,
  }

  if (request.sourceLanguageCode !== "auto"
    && request.sourceLanguageCode === request.targetLanguageCode) {
    options.onProgress?.(sourceText)
    return sourceText
  }

  // 纯系统模式的缓存独立命名，避免复用谷歌快路径写入的译文。
  // installedOnly（预热）本质就是「绝不碰谷歌、绝不碰宿主」，同样按纯系统模式处理。
  // 系统翻译面板开启 allowGoogle 时仍沿用 system_only 命名空间，保证跨进程缓存命中。
  const systemOnly = options.engineMode === "system" || options.installedOnly === true
  const panelGoogle = options.engineMode === "system"
    && options.allowGoogle === true
    && options.installedOnly !== true
  const key = cacheKey(request, systemOnly ? "system_only" : "system_translation")
  // installedOnly 预热必须真的跑一次已安装引擎：命中谷歌预热留下的缓存会让它
  // 假报 ok、模型却没有被唤醒（谷歌随后被限流时系统侧依旧是冷启动）。
  const cached = request.installedOnly ? undefined : cache.get(key)
  if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
    options.onProgress?.(cached.value)
    reportEngine(options, startedAt, cached.engine)
    return cached.value
  }

  // 系统扩展的跨进程缓存：同一段原文重复打开时直接命中，不再冷启动模型。
  if (systemOnly && !request.installedOnly) {
    const persisted = readSystemTranslationCacheEntry(
      request.sourceText,
      request.sourceLanguageCode,
      request.targetLanguageCode,
    )
    if (persisted) {
      const engine: EngineKind = persisted.engine === "google" ? "google" : "system"
      storeCache(key, persisted.value, engine)
      options.onProgress?.(persisted.value)
      reportEngine(options, startedAt, engine)
      return persisted.value
    }
  }

  // 默认双引擎并行竞速（快时≈谷歌耗时，慢时系统从 0ms 起跑不再叠加等待），
  // 谷歌冷却期（网络不通/被墙）内竞速自动退化为纯系统引擎；
  // systemOnly 则直接走系统 Translation，任何阶段都不请求谷歌。
  //
  // installedOnly 不参与在途共享：面板会先登记谷歌预热任务，预热若共享它
  // 就会拿到谷歌译文、假报 ok 而模型根本没热起来（谷歌被限流时系统侧仍冷启动）。
  const pending = request.installedOnly ? undefined : inFlight.get(key)
  if (pending) {
    // 在途任务只可能由不可取消调用方登记（预热/其他卡片），可安全等待；
    // 共享任务失败（双引擎均败或预热谷歌单引擎失败）时继续本地执行——
    // 谷歌失败已标记冷却，默认路径此时等价于系统单跑。
    const adopt = (result: RaceResult) => {
      if (systemOnly) {
        storeCache(key, result.value, result.engine)
        // 在途任务可能来自预热（完成时未必走下面 task 的落盘分支），补一次排队写入。
        queueSystemTranslationCache(
          request.sourceText,
          request.sourceLanguageCode,
          request.targetLanguageCode,
          result.value,
          result.engine,
        )
      }
      options.onProgress?.(result.value)
      reportEngine(options, startedAt, result.engine)
      return result.value
    }
    let panelFinished = false
    try {
      if (panelGoogle) {
        // 系统面板：在途的很可能只是一条谷歌预热。不等它跑完，直接让原生引擎
        // 同时起跑——谷歌健康时预热已先跑一小段（收益保留），谷歌被限流/弱网时
        // 系统引擎也不会被拖到谷歌 5s 超时之后。先成功者胜。
        const systemTask = runSystemEngine(request, options.translationHost, (value) => {
          if (panelFinished) return
          try { options.onProgress?.(value) } catch {}
        }).then((value): RaceResult => ({ value, engine: "system" }))
        try {
          const winner = await firstSuccess([
            { engine: "google", task: pending.then((result) => result.value) },
            { engine: "system", task: systemTask.then((result) => result.value) },
          ])
          throwIfCancelled(request)
          panelFinished = true
          return adopt(winner)
        } finally {
          // 无论成功、取消还是失败退出，落败系统的迟到进度一律不再上屏。
          panelFinished = true
        }
      }
      const result = await pending
      throwIfCancelled(request)
      return adopt(result)
    } catch (error) {
      panelFinished = true
      throwIfCancelled(request)
      // 共享任务失败时继续本地执行：谷歌已按既有规则进入冷却，剩下就是系统路径。
    }
  }

  // 可取消调用方不登记在途（避免自己取消时拒绝别人的共享请求），
  // 但仍可安全等待上面不可取消调用方登记的任务。
  // installedOnly 同样不登记：否则会覆盖面板刚登记的谷歌预热任务，卡片又落回系统冷启动。
  const shareInFlight = !request.isCancelled && !request.installedOnly
  // 系统面板开启 allowGoogle 后可以走双引擎竞速；其余 systemOnly 请求仍然是纯系统引擎。
  const useSystemEngineOnly = systemOnly && !panelGoogle
  const translationTask = useSystemEngineOnly
    ? runSystemEngine(request, options.translationHost, (value) => {
      // 与竞速路径的进度语义一致：回调异常不能打断原生翻译。
      try { options.onProgress?.(value) } catch {}
    }).then((value): RaceResult => ({ value, engine: "system" }))
    : runEngineRace(request, options)
  const task = translationTask.then((result) => {
    storeCache(key, result.value, result.engine)
    if (systemOnly) {
      // 落盘不进入 await 链：译文立即上屏，跨进程缓存排队到下一轮宏任务。
      queueSystemTranslationCache(
        request.sourceText,
        request.sourceLanguageCode,
        request.targetLanguageCode,
        result.value,
        result.engine,
      )
    }
    return result
  })
  if (shareInFlight) inFlight.set(key, task)
  try {
    const result = await task
    throwIfCancelled(request)
    // 最终完整译文统一在此回报；竞速结束后迟到的进度已静默。
    options.onProgress?.(result.value)
    reportEngine(options, startedAt, result.engine)
    return result.value
  } finally {
    if (shareInFlight && inFlight.get(key) === task) inFlight.delete(key)
  }
}

/** 单行超过谷歌单请求上限时，该行独占一组、交给 translateText 自己的分片竞速。 */
type LineGroup = { indices: number[]; text: string; oversize: boolean }

/**
 * 把谷歌返回的换行译文对齐到原行。空片段返回 null（不是原文）：调用方必须
 * 让它保持 pending，交给并行的系统引擎补翻；若在这里用原文占位，commit 会
 * 把该行标记为已完成，系统阶段就再也看不到它了。
 * 行数不一致时返回空数组，表示该组要退回逐行请求。
 */
export function alignGooglePieces(pieces: string[], count: number): (string | null)[] {
  if (pieces.length !== count) return []
  return pieces.map((piece) => {
    const value = String(piece || "").trim()
    return value ? value : null
  })
}

/** 把待译行按序打包成 ≤ GOOGLE_CHUNK_LENGTH 的组（相邻行用 \n 合并一次请求）。 */
function packLineGroups(sources: string[], pending: number[]): LineGroup[] {
  const groups: LineGroup[] = []
  let indices: number[] = []
  let text = ""
  const flush = () => {
    if (indices.length) {
      groups.push({ indices, text, oversize: false })
      indices = []
      text = ""
    }
  }
  for (const index of pending) {
    const line = sources[index]
    if (line.length > GOOGLE_CHUNK_LENGTH) {
      flush()
      groups.push({ indices: [index], text: line, oversize: true })
      continue
    }
    if (text) {
      const combined = `${text}\n${line}`
      if (combined.length > GOOGLE_CHUNK_LENGTH) flush()
    }
    indices.push(index)
    text = text ? `${text}\n${line}` : line
  }
  flush()
  return groups
}

/** 单个文本数组的一次系统批量（2 次尝试）；等待超时是终态不重试。 */
async function translateSystemChunkOnce(
  texts: string[],
  sourceLanguageCode: string,
  targetLanguageCode: string,
  options: TranslateTextOptions,
): Promise<string[]> {
  const request: TranslationRequest = {
    sourceText: texts.join("\n"),
    sourceLanguageCode,
    targetLanguageCode,
    priority: options.priority,
    isCancelled: options.isCancelled,
  }
  let lastError: unknown
  for (let attempt = 0; attempt < 2; attempt += 1) {
    throwIfCancelled(options)
    try {
      const values = await createSystemTranslationEngine(options.translationHost)
        .translateEach(request, texts)
      throwIfCancelled(options)
      if (values.length !== texts.length || values.some((item) => !item.trim())) {
        throw new Error("系统批量翻译没有返回完整译文。")
      }
      return values
    } catch (error) {
      throwIfCancelled(options)
      if (error instanceof SystemTranslationWaitError) throw error
      lastError = error
      if (attempt === 1) break
      await new Promise<void>((resolve) => setTimeout(resolve, 300))
    }
  }
  throw lastError instanceof Error ? lastError : new Error("系统翻译失败。")
}

/**
 * 系统批量逐行：先整批一次拿回全部对齐数组（1 次原生调用）；
 * 整批失败再按 8 行分组、组内再失败逐行——与 translate.ts 的
 * 「分组批量 → 逐片回退」同一思路，防止单次大数组调用失败
 * 拖垮整页截图翻译（谷歌冷却期时全部行都走这里）。
 *
 * 2026-10-19 修复：旧实现只要**任意一行**失败就整组抛错，上层再把
 * 未落定的行回退成原文（用户看到「后半页原样不翻」）。这里单行失败
 * 只留下空串，让上层按行回退原文并记录未完成数，不拖垮其它行。
 */
async function translateLinesWithSystem(
  texts: string[],
  sourceLanguageCode: string,
  targetLanguageCode: string,
  options: TranslateTextOptions,
): Promise<string[]> {
  try {
    return await translateSystemChunkOnce(texts, sourceLanguageCode, targetLanguageCode, options)
  } catch (error) {
    if (error instanceof SystemTranslationWaitError) throw error
    // 整批失败：小批直接逐行补救，大批先按 8 行分组再逐行，避免一行异常丢掉整组结果。
  }
  const results = new Array<string>(texts.length).fill("")
  // 小批整组失败后直接逐行补救，避免再次重复发送同一整组。
  const GROUP = texts.length <= 8 ? 1 : 8
  for (let start = 0; start < texts.length; start += GROUP) {
    throwIfCancelled(options)
    const group = texts.slice(start, start + GROUP)
    try {
      const values = await translateSystemChunkOnce(
        group, sourceLanguageCode, targetLanguageCode, options,
      )
      values.forEach((value, position) => { results[start + position] = value })
    } catch (groupError) {
      if (groupError instanceof SystemTranslationWaitError) throw groupError
      // 该组整体失败：逐行回退；单行失败只留空，继续尝试后面的行
      // （旧实现一行失败会把整组后续行全部放弃）。
      for (let offset = 0; offset < group.length; offset += 1) {
        throwIfCancelled(options)
        try {
          const values = await translateSystemChunkOnce(
            [group[offset]], sourceLanguageCode, targetLanguageCode, options,
          )
          results[start + offset] = values[0] ?? ""
        } catch (lineError) {
          if (lineError instanceof SystemTranslationWaitError) throw lineError
          results[start + offset] = ""
        }
      }
    }
  }
  return results
}

/**
 * 单行是否「已经是目标语言」。
 *
 * 仅用于**显示层**完成度判断（例：截图里原本就是中文的句子不标红），
 * 不参与 translateLines 的短路：逐行语言识别会把含中文的混排行误判成
 * 目标语言，一旦据此短路就真的不翻（2026-10-19 实测）。
 */
export function isTargetLanguageLine(line: string, source: string, target: string): boolean {
  if (source !== "auto" && source === target) return true
  // 目标语言是中文：纯中文行不需再翻；含英文单词的行（中英混排）照翻。
  if (target === "zh-Hans" || target === "zh-Hant" || target === "zh") {
    const han = (line.match(/\p{Script=Han}/gu) ?? []).length
    if (!han) return false
    if (/[A-Za-z]{2,}/.test(line)) return false
    if (/[\u3040-\u30ff\uac00-\ud7af]/.test(line)) return false
    return true
  }
  // 目标语言是英文：纯 ASCII 且有英文单词时短路。
  if (target === "en") return /^[\x20-\x7e]+$/.test(line) && /[A-Za-z]{2,}/.test(line)
  return false
}

/**
 * 截图多行批量翻译：与 translateText 同一套语言解析／缓存，但一次调用
 * 处理全部行——逐行串行 translateText 是截图翻译慢的根因（N 次请求 +
 * N 次原生排队）。这里：
 * 1) 未命中缓存的行打包成组，谷歌组内并发（≤4 组），一组一次请求、
 *    按换行拆回每行（实测两端点保留换行）；拆回数量对不上时该组退回
 *    逐行请求，保证与 OCR 行一一对应；
 * 2) 系统原生批量与谷歌**并行**（谷歌先手 1.5s），先到先得、按行落定；
 *    旧实现是谷歌失败后才串行开始原生，坏网络下白白叠加 5 秒。
 * 返回数组与输入等长对齐；两个引擎都没给出结果才抛错。
 * 不回报 onProgress／onSourceLanguageDetected 等界面回调（截图无逐行 UI）。
 */
export async function translateLines(
  texts: string[],
  options: TranslateTextOptions = {},
): Promise<string[]> {
  throwIfCancelled(options)
  const sources = texts.map((item) => normalize(item))
  if (!sources.length) return []

  const preferences = loadPreferences()
  const selectedSource = options.sourceLanguageCode ?? preferences.defaultSourceLanguageCode
  const targetLanguageCode = options.targetLanguageCode ?? preferences.defaultTargetLanguageCode
  const autoDetectionEnabled = options.stabilizeAutoSource !== false
    && (selectedSource === "auto" || options.autoCorrectSourceLanguage === true)
  const resolveSource = (unitText: string): string => {
    if (!autoDetectionEnabled) return selectedSource
    const detected = options.autoCorrectSourceLanguage === true
      ? detectedAutoSourceLanguage(unitText)
      : stableAutoSource(unitText, targetLanguageCode)
    return detected ?? selectedSource
  }
  const lineKey = (line: string, source: string) => cacheKey({
    sourceText: line,
    sourceLanguageCode: source,
    targetLanguageCode,
  })

  const results: Array<string | undefined> = sources.map(() => undefined)
  // 每行解析一次的源语言直接复用到错位补翻、单行补翻与缓存键，避免同一原文重复跑原生语言识别。
  const lineSources: string[] = sources.map(() => selectedSource)
  const pending: number[] = []
  // 相同（原文 + 源语言）行去重：截图里重复按钮/标签只翻一次，结果回填所有同文行。
  const duplicates = new Map<number, number[]>()
  const seenPending = new Map<string, number>()
  sources.forEach((line, index) => {
    if (!line) {
      results[index] = ""
      return
    }
    const source = resolveSource(line)
    lineSources[index] = source
    if (source !== "auto" && source === targetLanguageCode) {
      results[index] = line
      return
    }
    const key = lineKey(line, source)
    const cached = cache.get(key)
    if (cached && Date.now() - cached.timestamp < CACHE_TTL
      && !(cached.value === line && source !== targetLanguageCode)) {
      results[index] = cached.value
      return
    }
    const primary = seenPending.get(key)
    if (primary !== undefined) {
      let peers = duplicates.get(primary)
      if (!peers) {
        peers = []
        duplicates.set(primary, peers)
      }
      peers.push(index)
      return
    }
    seenPending.set(key, index)
    pending.push(index)
  })
  if (!pending.length) {
    return results.map((value, index) => value ?? sources[index])
  }
  const resolvedFromCache = results.filter((value) => value !== undefined).length

  // 按行落定：谷歌与系统并行写同一份 results，先到的那份生效。
  const filled = new Set<number>()
  let headStartTimer: ReturnType<typeof setTimeout> | undefined
  let wakeHeadStart: (() => void) | undefined
  let settleAll: () => void = () => {}
  const allFilled = new Promise<void>((resolve) => {
    settleAll = () => {
      if (headStartTimer !== undefined) {
        clearTimeout(headStartTimer)
        headStartTimer = undefined
      }
      wakeHeadStart?.()
      wakeHeadStart = undefined
      resolve()
    }
  })
  const commit = (index: number, line: string, source: string, engine: EngineKind) => {
    if (filled.has(index)) return
    filled.add(index)
    results[index] = line
    const peers = duplicates.get(index)
    if (peers) {
      for (const peer of peers) results[peer] = line
    }
    if (line && line !== sources[index]) {
      storeCache(lineKey(sources[index], source), line, engine)
    }
    if (filled.size === pending.length) settleAll()
  }

  const groups = isGoogleEngineAvailable() ? packLineGroups(sources, pending) : []
  const activeStages = groups.length ? 2 : 1
  let closedStages = 0
  let lastError: unknown
  const closeStage = (error?: unknown) => {
    if (error !== undefined) lastError = error
    closedStages += 1
    // 取消时不再等慢的那一方，避免关页后进程被原生调用拖住。
    if (closedStages >= activeStages || options.isCancelled?.()) settleAll()
  }

  // 谷歌组阶段：组并发，单组失败只交给系统补翻，不拖垮其它组。
  // 只有这一轮所有 Google 请求都失败，才进入全局冷却；一批失败而
  // 其它批次成功时不能把后续截图/App Store 翻译误导到慢速系统路径。
  const googleStage = async () => {
    let cursor = 0
    let googleRequestSucceeded = false
    let googleRequestFailed = false
    // 组请求与错位逐行请求共用同一信号量：任何时刻在途谷歌请求总数 ≤ GOOGLE_CONCURRENCY。
    const googleSlots = createSemaphore(GOOGLE_CONCURRENCY)
    const fetchGroupChunk = (text: string, source: string) => googleSlots.run(
      () => translateGoogleChunk(text, source, targetLanguageCode),
    )
    // 单行超长时只需知道它最终用的引擎来计入「整轮有成功」，其余完全复用 translateText。
    const translateOversizeLine = async (index: number, groupText: string) => {
      let resolvedEngine: "google" | "system" = "google"
      const value = (await translateText(groupText, {
        ...options,
        onEngineResolved: (info) => {
          resolvedEngine = info.engine
          if (info.engine === "google") googleRequestSucceeded = true
          try { options.onEngineResolved?.(info) } catch {}
        },
      })).replace(/\s*\n+\s*/g, " ").trim()
      // Empty output must stay pending so the system stage can retry it.
      if (value) commit(index, value, lineSources[index], resolvedEngine)
    }
    // 错位组内逐行有界并发：每行独立结算，成功即提交，失败/空结果留 pending 给系统补翻。
    const fallbackGroupLines = async (indices: number[]) => {
      let lineCursor = 0
      const lineWorker = async () => {
        while (true) {
          throwIfCancelled(options)
          const position = lineCursor
          lineCursor += 1
          if (position >= indices.length) return
          const index = indices[position]
          if (filled.has(index)) continue
          const lineSource = lineSources[index]
          try {
            const translated = (await googleSlots.run(
              () => translateGoogleChunk(sources[index], lineSource, targetLanguageCode),
            )).replace(/\s*\n+\s*/g, " ").trim()
            throwIfCancelled(options)
            if (translated) {
              googleRequestSucceeded = true
              commit(index, translated, lineSource, "google")
            }
          } catch (error) {
            if (options.isCancelled?.()) throw error
          }
        }
      }
      const lanes = Math.min(GOOGLE_FALLBACK_GROUP_CONCURRENCY, indices.length)
      await Promise.all(Array.from({ length: lanes }, () => lineWorker()))
    }
    const worker = async () => {
      while (true) {
        const group = groups[cursor]
        cursor += 1
        if (!group) return
        throwIfCancelled(options)
        try {
          if (group.oversize) {
            await translateOversizeLine(group.indices[0], group.text)
            continue
          }
          const source = group.indices.length === 1
            ? lineSources[group.indices[0]]
            : resolveSource(group.text)
          const value = (await fetchGroupChunk(group.text, source)).trim()
          const aligned = alignGooglePieces(value.split("\n"), group.indices.length)
          if (aligned.length) {
            // Empty pieces stay pending so the system stage can retry them.
            let committed = false
            group.indices.forEach((index, position) => {
              const piece = aligned[position]
              if (!piece) return
              commit(index, piece, source, "google")
              committed = true
            })
            if (committed) googleRequestSucceeded = true
          } else {
            // 换行数对不上：该组退回有界并发逐行请求（受共享 googleSlots ≤6 约束），
            // 行与行一一对应优先于请求数；单行失败不拖垮其它行，留给系统批量补。
            await fallbackGroupLines(group.indices)
          }
        } catch (error) {
          if (options.isCancelled?.()) throw error
          // 组请求失败（超时/限流）：只记录本组，剩余行交给并行的系统批量。
          googleRequestFailed = true
          lastError = error
        }
      }
    }
    const workerCount = Math.min(GOOGLE_CONCURRENCY, groups.length)
    await Promise.all(Array.from({ length: workerCount }, () => worker()))
    if (googleRequestFailed && !googleRequestSucceeded) markGoogleEngineBlocked()
  }

  // 系统批量阶段：与谷歌并行，只补「谷歌还没给出行」的部分。
  const systemStage = async () => {
    if (groups.length && filled.size < pending.length) {
      // 谷歌先手窗口：健康网络在窗口内就把所有行填完，立即清定时器并跳过原生会话。
      await new Promise<void>((resolve) => {
        wakeHeadStart = resolve
        headStartTimer = safeTimeout(() => {
          headStartTimer = undefined
          wakeHeadStart = undefined
          resolve()
        }, NATIVE_HEAD_START_MS)
      })
    }
    if (filled.size === pending.length) return
    const missing = pending.filter((index) => !filled.has(index))
    if (!missing.length) return
    const batchTexts = missing.map((index) => sources[index])
    const batchSource = resolveSource(batchTexts.join("\n"))
    const values = await translateLinesWithSystem(
      batchTexts, batchSource, targetLanguageCode, options,
    )
    missing.forEach((index, position) => {
      const value = values[position] ?? ""
      // 2026-10-19：系统某行为空时先不提交原文；留在 pending 里由下面
      // 的补翻循环再试一次，仍失败才回退原文，避免「一次空结果 = 永远原文」。
      if (value.trim()) commit(index, value.trim(), batchSource, "system")
    })
    // 补翻：谷歌冷却/限流时系统批量可能只返回部分行。旧实现把剩余行
    // 直接回退原文，用户看到的是「后半页原样没翻」。这里对仍缺的行
    // 再走一次单行系统翻译（全局并发槽会自然排队）；仍失败才回退原文。
    const stillMissing = pending.filter((index) => !filled.has(index))
    if (stillMissing.length && !options.isCancelled?.()) {
      for (const index of stillMissing) {
        if (filled.has(index)) continue
        throwIfCancelled(options)
        try {
          const retrySource = lineSources[index]
          const retry = await translateLinesWithSystem(
            [sources[index]], retrySource, targetLanguageCode, options,
          )
          const value = (retry[0] ?? "").trim()
          if (value) commit(index, value, retrySource, "system")
        } catch (error) {
          if (options.isCancelled?.()) throw error
          if (error instanceof SystemTranslationWaitError) throw error
        }
      }
    }
  }

  // 两个阶段都不等待对方：谁先填满谁结束，避免任何一方把总耗时拖长。
  const stages: Array<Promise<void>> = []
  if (groups.length) {
    stages.push(googleStage().then(() => closeStage(), (error) => closeStage(error)))
  }
  stages.push(systemStage().then(() => closeStage(), (error) => closeStage(error)))
  await allFilled
  throwIfCancelled(options)
  void Promise.allSettled(stages)

  // 一行都没拿到（连缓存也没有）、且有真实错误时保留旧语义（界面能显示原因）；
  // 否则未落定的行回退原文，不能让截图结果整页失败。
  if (!filled.size && resolvedFromCache === 0 && lastError !== undefined && activeStages > 0) {
    throw lastError instanceof Error ? lastError : new Error("截图翻译失败。")
  }
  // 2026-10-19：仍有未完成的行时，不再默默当成功返回原文。
  // 给调用方一个可区分的错误（界面能提示「部分未翻」而不是让用户以为翻完了）；
  // 已完成的译文仍随错误消息返回不了，所以这里改为抛出带行号的错误，
  // 由截图入口重试或提示。若只差 1～2 行（常见：谷歌限流 + 系统单行失败），
  // 回退原文更友好，但会在 results 里保留标记：
  const missing = pending.filter((index) => !filled.has(index))
  if (missing.length) {
    // 少量行失败：保留原文 + 控制台警告；超过一半失败才抛错（整页失败）。
    if (missing.length > Math.max(2, Math.ceil(pending.length * 0.5))) {
      throw lastError instanceof Error
        ? lastError
        : new Error(`截图翻译有 ${missing.length} 行未完成，请重试。`)
    }
    try { options.onPartialFailure?.(missing.length, pending.length) } catch {}
  }
  return results.map((value, index) => value ?? sources[index])
}

/**
 * 系统翻译界面专用：脚本启动时用当前输入预热谷歌快路径，与扩展冷启动、
 * 界面呈现重叠；结果写入同一缓存与在途表，界面内首次翻译可直接复用，
 * 失败静默（失败本身会按既有规则标记谷歌冷却，界面随后直接回退系统引擎）。
 * 刻意不预热系统引擎，避免在界面宿主之外触发原生语言确认提示。
 *
 * systemOnly=true：键走系统面板的 system_only 命名空间，并写入跨进程缓存，
 * 与 translateText(engineMode="system", allowGoogle=true) 完全对齐。
 */
export function prewarmGoogleTranslation(
  text: string,
  options: {
    sourceLanguageCode?: string
    targetLanguageCode?: string
    autoCorrectSourceLanguage?: boolean
    /** 系统翻译面板：与卡片首翻同命名空间（system_only）+ 跨进程缓存。 */
    systemOnly?: boolean
  } = {},
) {
  try {
    if (!isGoogleEngineAvailable()) return
    const sourceText = normalize(text)
    if (!sourceText) return
    const preferences = loadPreferences()
    const selectedSource = options.sourceLanguageCode ?? preferences.defaultSourceLanguageCode
    const targetLanguageCode = options.targetLanguageCode ?? preferences.defaultTargetLanguageCode
    // 与界面卡片首次调用保持完全一致的语言解析，缓存键才能对齐。
    const autoDetectionEnabled = selectedSource === "auto" || options.autoCorrectSourceLanguage === true
    const detectedSource = autoDetectionEnabled
      ? (options.autoCorrectSourceLanguage === true
        ? detectedAutoSourceLanguage(sourceText)
        : stableAutoSource(sourceText, targetLanguageCode))
      : undefined
    const request: TranslationRequest = {
      sourceText,
      sourceLanguageCode: detectedSource ?? selectedSource,
      targetLanguageCode,
    }
    const key = cacheKey(request, options.systemOnly ? "system_only" : "system_translation")
    const cached = cache.get(key)
    if (cached && Date.now() - cached.timestamp < CACHE_TTL) return
    if (inFlight.has(key)) return
    const task = runGoogleFastPath(request, undefined)
      .then((value): RaceResult => {
        storeCache(key, value, "google")
        if (options.systemOnly) {
          queueSystemTranslationCache(
            request.sourceText,
            request.sourceLanguageCode,
            request.targetLanguageCode,
            value,
            "google",
          )
        }
        return { value, engine: "google" }
      })
    inFlight.set(key, task)
    const cleanup = () => {
      if (inFlight.get(key) === task) inFlight.delete(key)
    }
    task.then(cleanup, cleanup)
  } catch {}
}

/** 预热结果：供系统翻译界面打一行诊断（真机首翻耗时定位用）。 */
export type SystemPrewarmResult = {
  ok: boolean
  durationMs: number
  /** true=整篇短文本预热；false=长文本只唤醒模型。 */
  shortText: boolean
  reason?: string
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 系统翻译界面专用：与扩展冷启动/面板呈现重叠，预热首条纯系统译文。
 *
 * 只走 translateInstalledBatch（已安装语言、无宿主 UI），不会在界面外弹语言
 * 下载提示；语言包没装时立即失败（installedOnly 硬闸，绝不回退宿主），卡片
 * 随后按自己的节奏走宿主 Translation。
 *
 * 返回结果供界面打诊断日志（ok/耗时/原因），调用方永远不需要 catch。
 * 长文本不预热整篇：卡片会分片并逐段显示，整篇预热反而推迟首屏进度。
 */
export function prewarmSystemTranslation(
  text: string,
  options: {
    sourceLanguageCode?: string
    targetLanguageCode?: string
    autoCorrectSourceLanguage?: boolean
    /** 仅供测试/诊断注入：默认 Translation.shared。 */
    translationHost?: Translation
  } = {},
): Promise<SystemPrewarmResult> {
  const startedAt = Date.now()
  const settle = (ok: boolean, reason?: string, shortText = true): SystemPrewarmResult => ({
    ok,
    durationMs: Date.now() - startedAt,
    shortText,
    reason,
  })
  try {
    const sourceText = normalize(text)
    if (!sourceText) return Promise.resolve(settle(false, "空原文"))
    const preferences = loadPreferences()
    const selectedSource = options.sourceLanguageCode ?? preferences.defaultSourceLanguageCode
    const targetLanguageCode = options.targetLanguageCode ?? preferences.defaultTargetLanguageCode

    // 与 translateText 完全同一套语言解析：面板默认源语言是 auto，若这里直接
    // 拿 "auto" 去请求已安装语言批量，引擎会以「需要明确的原文语言」快速失败，
    // 预热永远无效、卡片首翻回到宿主慢路径。先按卡片的口径把原文语言敲定，
    // 源语言解析结果和缓存键才能对齐。
    const resolvedSource = selectedSource === "auto"
      ? (options.autoCorrectSourceLanguage === true
        ? detectedAutoSourceLanguage(sourceText)
        : stableAutoSource(sourceText, targetLanguageCode))
      : selectedSource
    if (!resolvedSource || resolvedSource === "auto") {
      return Promise.resolve(settle(false, "原文语言未识别"))
    }

    if (sourceText.length <= SYSTEM_CHUNK_LENGTH) {
      return translateText(sourceText, {
        sourceLanguageCode: resolvedSource,
        targetLanguageCode,
        autoCorrectSourceLanguage: options.autoCorrectSourceLanguage,
        engineMode: "system",
        installedOnly: true,
        translationHost: options.translationHost,
      }).then(
        (value) => settle(!!String(value || "").trim()),
        (error) => settle(false, errorMessage(error)),
      )
    }

    // 长文本只用一个短样本把模型/语言包唤醒，让卡片的第一片不用再等冷启动。
    return createSystemTranslationEngine(options.translationHost)
      .translateInstalledBatch(
        { sourceText: "Hello", sourceLanguageCode: resolvedSource, targetLanguageCode },
        ["Hello"],
      )
      .then(
        () => settle(true, undefined, false),
        (error) => settle(false, errorMessage(error), false),
      )
  } catch (error) {
    return Promise.resolve(settle(false, errorMessage(error)))
  }
}
