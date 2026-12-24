import type { TranslationRequest, TranslationResult } from "./types"
import { safeTimeout } from "./guarded"

type SystemRequestWaiter = {
  wake: () => void
  priority: number
  order: number
}

type RequestSlotState = {
  active: number
  waiters: SystemRequestWaiter[]
}

/**
 * 宿主 Translation 会话不能重入，全局仍然只放行 1 条；
 * 已安装语言的 translateInstalledBatch 不依赖宿主 UI，实测可安全并发，
 * 给系统翻译扩展开 2 条通道做分片流水线。其他管线不走这个通道。
 */
const HOST_REQUEST_SLOTS: RequestSlotState = { active: 0, waiters: [] }
const INSTALLED_REQUEST_SLOTS: RequestSlotState = { active: 0, waiters: [] }
const HOST_REQUEST_CONCURRENCY = 1
const INSTALLED_REQUEST_CONCURRENCY = 2
const SYSTEM_WAIT_TIMEOUT_MS = 120_000
let systemRequestOrder = 0

function wakeNextRequest(state: RequestSlotState, concurrency: number) {
  if (state.active >= concurrency || state.waiters.length === 0) return
  let nextIndex = 0
  for (let index = 1; index < state.waiters.length; index += 1) {
    const current = state.waiters[index]
    const next = state.waiters[nextIndex]
    if (current.priority > next.priority
      || (current.priority === next.priority && current.order < next.order)) {
      nextIndex = index
    }
  }
  const next = state.waiters.splice(nextIndex, 1)[0]
  next?.wake()
}

/** Terminal for this attempt: retrying would queue behind the same native call. */
export class SystemTranslationWaitError extends Error {}

/** 已安装语言路径不可用（未下载/系统过旧）：调用方应立即回退宿主 Translation。 */
export class InstalledTranslationUnavailableError extends Error {}

function observeSystemRequest<T>(task: Promise<T>, isCancelled?: () => boolean): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const deadline = Date.now() + SYSTEM_WAIT_TIMEOUT_MS
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (error: unknown, value?: T) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      if (error !== undefined) reject(error)
      else resolve(value as T)
    }
    const check = () => {
      let cancelled = false
      try {
        cancelled = isCancelled?.() === true
      } catch {
        // isCancelled 是调用方注入的闭包：抛错按「未取消」继续，靠 deadline
        // 兜底结束。定时器回调里的同步异常会终止整个脚本，不能让它裸抛。
        cancelled = false
      }
      if (cancelled) {
        finish(new SystemTranslationWaitError("翻译任务已取消。"))
      } else if (Date.now() >= deadline) {
        finish(new SystemTranslationWaitError("系统翻译等待超时。请确认语言提示或下载已完成，再点重试；仍无响应时请关闭并重新打开翻译页面。"))
      } else {
        timer = safeTimeout(check, 200)
      }
    }
    task.then((value) => {
      let cancelled = false
      try { cancelled = isCancelled?.() === true } catch { cancelled = false }
      if (cancelled) finish(new SystemTranslationWaitError("翻译任务已取消。"))
      else finish(undefined, value)
    }, (error) => finish(error ?? new Error("系统翻译失败。")))
    check()
  })
}

function resolveSystemLanguageCode(code: string | undefined) {
  if (!code || code === "auto") return undefined
  if (code === "zh-Hans") return "zh"
  if (code === "zh-Hant") return "zh-Hant"
  return code
}

async function withRequestSlot<T>(
  state: RequestSlotState,
  concurrency: number,
  work: () => Promise<T>,
  isCancelled?: () => boolean,
  priority = 0,
): Promise<T> {
  while (state.active >= concurrency) {
    if (isCancelled?.()) throw new Error("翻译任务已取消。")
    let wake: () => void = () => {}
    const waiter: SystemRequestWaiter = {
      wake: () => wake(),
      priority: Number.isFinite(priority) ? priority : 0,
      order: systemRequestOrder++,
    }
    const waiting = new Promise<void>((resolve) => {
      wake = resolve
      state.waiters.push(waiter)
    })
    let waitFailed = false
    try {
      await observeSystemRequest(waiting, isCancelled)
    } catch (error) {
      waitFailed = true
      throw error
    } finally {
      const index = state.waiters.indexOf(waiter)
      if (index >= 0) state.waiters.splice(index, 1)
      if (waitFailed && state.active < concurrency) {
        wakeNextRequest(state, concurrency)
      }
    }
  }
  if (isCancelled?.()) {
    // This waiter consumed a wake-up without taking the free slot. Pass it on.
    wakeNextRequest(state, concurrency)
    throw new Error("翻译任务已取消。")
  }
  state.active += 1
  let slotReleased = false
  const releaseSlot = () => {
    if (slotReleased) return
    slotReleased = true
    state.active = Math.max(0, state.active - 1)
    wakeNextRequest(state, concurrency)
  }
  // Native Translation cannot be cancelled. Keep the slot until it actually
  // settles: an observer timeout must not let another native call overlap it.
  const nativeTask = (async () => {
    try {
      return await work()
    } finally {
      releaseSlot()
    }
  })()
  return await observeSystemRequest(nativeTask, isCancelled)
}

function withSystemRequestSlot<T>(work: () => Promise<T>, isCancelled?: () => boolean, priority = 0): Promise<T> {
  return withRequestSlot(HOST_REQUEST_SLOTS, HOST_REQUEST_CONCURRENCY, work, isCancelled, priority)
}

function withInstalledRequestSlot<T>(work: () => Promise<T>, isCancelled?: () => boolean, priority = 0): Promise<T> {
  return withRequestSlot(INSTALLED_REQUEST_SLOTS, INSTALLED_REQUEST_CONCURRENCY, work, isCancelled, priority)
}

export function createSystemTranslationEngine(translationHost?: Translation) {
  const translator = translationHost || Translation.shared
  const languageOptions = (request: TranslationRequest) => {
    const target = resolveSystemLanguageCode(request.targetLanguageCode)
    const source = resolveSystemLanguageCode(request.sourceLanguageCode)
    // When source is automatic, omit it exactly as required by Translation.
    // The bound translationHost can then present native disambiguation or
    // language-download UI instead of receiving a guessed language code.
    return source ? { source, target } : { target }
  }

  return {
    async translate(request: TranslationRequest): Promise<TranslationResult> {
      const sourceText = String(request.sourceText || "").trim()
      if (!sourceText) throw new Error("请提供需要翻译的原文。")

      return await withSystemRequestSlot(async () => {
        const options = languageOptions(request)
        if (options.source && options.target && options.source === options.target) {
          return { translatedText: sourceText }
        }
        const translatedText = await translator.translate({
          text: sourceText,
          ...options,
        })
        const value = String(translatedText || "").trim()
        if (!value) throw new Error("系统翻译没有返回可用译文。")
        return { translatedText: value }
      }, request.isCancelled, request.priority)
    },

    async translateBatch(request: TranslationRequest, texts: string[]): Promise<TranslationResult> {
      const sourceTexts = texts.map((item) => String(item || "")).filter((item) => item.length > 0)
      if (!sourceTexts.length) throw new Error("请提供需要翻译的原文。")

      return await withSystemRequestSlot(async () => {
        const options = languageOptions(request)
        if (options.source && options.target && options.source === options.target) {
          return { translatedText: sourceTexts.join("") }
        }
        const translated = await translator.translateBatch({
          texts: sourceTexts,
          ...options,
        })
        if (!Array.isArray(translated) || translated.length !== sourceTexts.length) {
          throw new Error("系统批量翻译没有返回完整译文。")
        }
        const values = translated.map((item) => String(item || "").trim())
        if (values.some((item) => !item)) {
          throw new Error("系统批量翻译返回了空译文。")
        }
        const translatedText = values.join("").trim()
        if (!translatedText) throw new Error("系统翻译没有返回可用译文。")
        return { translatedText }
      }, request.isCancelled, request.priority)
    },

    /**
     * 已安装语言的无 UI 批量（iOS 26+/macOS 26+）：不需要 translationHost，
     * 也不会在界面外弹出语言下载提示。语言未安装/系统过旧时抛出
     * InstalledTranslationUnavailableError，由调用方回退宿主 translateBatch。
     */
    async translateInstalledBatch(request: TranslationRequest, texts: string[]): Promise<TranslationResult> {
      const sourceTexts = texts.map((item) => String(item || "")).filter((item) => item.length > 0)
      if (!sourceTexts.length) throw new Error("请提供需要翻译的原文。")

      return await withInstalledRequestSlot(async () => {
        const options = languageOptions(request)
        if (!options.source) {
          throw new InstalledTranslationUnavailableError("已安装语言翻译需要明确的原文语言。")
        }
        if (options.source === options.target) {
          return { translatedText: sourceTexts.join("") }
        }
        const translator = translationHost || Translation.shared
        const installed = (translator as any).translateInstalledBatch
        if (typeof installed !== "function") {
          throw new InstalledTranslationUnavailableError("当前系统不支持已安装语言翻译。")
        }
        let translated: unknown
        try {
          translated = await installed.call(translator, {
            texts: sourceTexts,
            source: options.source,
            target: options.target,
          })
        } catch (error) {
          if (error instanceof SystemTranslationWaitError) throw error
          throw new InstalledTranslationUnavailableError(
            error instanceof Error ? error.message : "已安装语言翻译不可用。",
          )
        }
        if (!Array.isArray(translated) || translated.length !== sourceTexts.length) {
          throw new Error("系统批量翻译没有返回完整译文。")
        }
        const values = translated.map((item) => String(item || "").trim())
        if (values.some((item) => !item)) {
          throw new Error("系统批量翻译返回了空译文。")
        }
        const translatedText = values.join("").trim()
        if (!translatedText) throw new Error("系统翻译没有返回可用译文。")
        return { translatedText }
      }, request.isCancelled, request.priority)
    },

    /**
     * 逐条批量：texts 进、与输入等长对齐的数组出（截图翻译用它一次
     * 原生调用拿回每行译文，替代 N 次串行 translate）。空串不进原生、
     * 原位返回 ""；任一条返回空译文都整体抛错（由调用方重试/回退）。
     */
    async translateEach(request: TranslationRequest, texts: string[]): Promise<string[]> {
      const aligned = texts.map((item) => String(item || "").trim())
      const results = aligned.map(() => "")
      const validIndices: number[] = []
      const validTexts: string[] = []
      aligned.forEach((item, index) => {
        if (item) {
          validIndices.push(index)
          validTexts.push(item)
        }
      })
      if (!validTexts.length) return results

      const options = languageOptions(request)
      if (options.source && options.target && options.source === options.target) {
        validIndices.forEach((index, position) => { results[index] = validTexts[position] })
        return results
      }
      const translated = await withSystemRequestSlot(async () => {
        const value = await translator.translateBatch({
          texts: validTexts,
          ...options,
        })
        if (!Array.isArray(value) || value.length !== validTexts.length) {
          throw new Error("系统批量翻译没有返回完整译文。")
        }
        return value.map((item) => String(item || "").trim())
      }, request.isCancelled, request.priority)
      if (translated.some((item) => !item)) {
        throw new Error("系统批量翻译返回了空译文。")
      }
      validIndices.forEach((index, position) => { results[index] = translated[position] })
      return results
    },
  }
}
