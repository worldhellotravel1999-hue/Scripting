// 验证系统翻译面板的 allowGoogle 快路径（2026-12-20）：
// 1) engineMode="system" + allowGoogle + 谷歌健康 → 谷歌先返回，引擎回报 google；
// 2) installedOnly 预热必须真跑已安装引擎：即使 system_only 缓存里已有谷歌译文，
//    也不能直接命中缓存假报 ok（否则模型没热起来，谷歌被限流时首翻仍冷启动）；
// 3) 谷歌预热在途时，面板首翻复用同一在途任务（same key），不再重复请求；
// 4) 谷歌冷却 → 自动回落系统引擎（保持既有兜底）；
// 5) installedOnly 硬闸不受 allowGoogle 影响：绝不回退宿主、绝不请求谷歌；
// 6) 二次调用命中 system_only 内存缓存 0ms。
import { Script } from "scripting"
import { markGoogleEngineBlocked } from "../core/google_engine"
import { prewarmGoogleTranslation, translateText } from "../core/translate"

;(globalThis as any).Storage = { get: () => null, set: () => {}, remove: () => {} }

function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message)
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

function nonce() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

async function main() {
  // 慢宿主：验证谷歌健康时不需要等原生引擎。
  let hostCalls = 0
  const slowHost = {
    async translateInstalledBatch() {
      hostCalls += 1
      await sleep(8000)
      return ["宿主慢译文"]
    },
    async translate() {
      hostCalls += 1
      throw new Error("不应调用宿主 translate")
    },
    async translateBatch() {
      hostCalls += 1
      throw new Error("不应调用宿主 translateBatch")
    },
  } as unknown as Translation

  // 案例 1：谷歌健康 → 系统面板 allowGoogle 由谷歌先返回。
  const text = `The system translation panel now races the Google fast path. Probe ${nonce()}.`
  let engine = "?"
  const started = Date.now()
  const value = await translateText(text, {
    sourceLanguageCode: "en",
    targetLanguageCode: "zh-Hans",
    engineMode: "system",
    allowGoogle: true,
    translationHost: slowHost,
    onEngineResolved: (info) => { engine = info.engine },
  })
  const elapsed = Date.now() - started
  assert(value.trim().length > 0 && value !== text, `谷歌快路径没有返回译文：${value}`)
  assert(engine === "google", `引擎回报不是 google：${engine}`)
  assert(elapsed < 3000, `谷歌健康时首翻仍慢：${elapsed}ms`)
  // 短文本仍是「谷歌 + 系统」并行竞速（与主界面同一套语义），因此原生会话
  // 可能同时被启动；只要谷歌先胜、没有等到原生冷启动即可。
  assert(hostCalls <= 1, `启动了多次原生会话：hostCalls=${hostCalls}`)
  console.log(`[panel-google-1] ok engine=${engine} ${elapsed}ms len=${value.length} hostCalls=${hostCalls}`)

  // 案例 2：installedOnly 不能被 system_only 里的谷歌缓存短路（必须真跑已安装引擎）。
  let warmInstalledCalls = 0
  const warmHost = {
    async translateInstalledBatch(request: { texts: string[] }) {
      warmInstalledCalls += 1
      return request.texts.map((item) => `预热:${item.slice(0, 8)}`)
    },
    async translate() {
      throw new Error("installedOnly 不得调用宿主 translate")
    },
    async translateBatch() {
      throw new Error("installedOnly 不得调用宿主 translateBatch")
    },
  } as unknown as Translation
  const warmValue = await translateText(text, {
    sourceLanguageCode: "en",
    targetLanguageCode: "zh-Hans",
    engineMode: "system",
    allowGoogle: true,
    installedOnly: true,
    translationHost: warmHost,
  })
  assert(warmInstalledCalls >= 1, "installedOnly 命中了谷歌缓存、没有真正唤醒已安装引擎")
  assert(warmValue.startsWith("预热:"), `installedOnly 返回了非引擎译文：${warmValue}`)
  console.log(`[panel-google-2] ok installedCalls=${warmInstalledCalls}`)

  // 案例 3：谷歌预热在途时，面板首翻复用同一在途任务（不重复请求）。
  const sharedText = `Prewarm should be shared with the panel card ${nonce()}.`
  prewarmGoogleTranslation(sharedText, {
    sourceLanguageCode: "en",
    targetLanguageCode: "zh-Hans",
    systemOnly: true,
  })
  // 给预热足够时间发车并在途；卡片此时挂载。
  await sleep(60)
  let sharedEngine = "?"
  const sharedStarted = Date.now()
  const sharedValue = await translateText(sharedText, {
    sourceLanguageCode: "en",
    targetLanguageCode: "zh-Hans",
    engineMode: "system",
    allowGoogle: true,
    translationHost: slowHost,
    onEngineResolved: (info) => { sharedEngine = info.engine },
  })
  const sharedMs = Date.now() - sharedStarted
  assert(sharedValue.trim().length > 0, "在途共享没有返回译文")
  assert(sharedEngine === "google", `在途共享引擎回报异常：${sharedEngine}`)
  assert(sharedMs < 4000, `在途共享未生效（等待窗口未起作用）：${sharedMs}ms`)
  console.log(`[panel-google-3] ok shared ${sharedMs}ms engine=${sharedEngine}`)

  // 案例 4：谷歌冷却 → 自动回落系统引擎（用替身宿主验证）。
  markGoogleEngineBlocked()
  let hostEngineCalled = 0
  const fakeHost = {
    async translateInstalledBatch(request: { texts: string[] }) {
      hostEngineCalled += 1
      return request.texts.map((item) => `系统:${item}`)
    },
    async translate() {
      throw new Error("不应调用宿主 translate")
    },
    async translateBatch() {
      throw new Error("不应调用宿主 translateBatch")
    },
  } as unknown as Translation
  let fallbackEngine = "?"
  const fallbackText = `Google is cooling down, system engine should take over ${nonce()}.`
  const fallbackValue = await translateText(fallbackText, {
    sourceLanguageCode: "en",
    targetLanguageCode: "zh-Hans",
    engineMode: "system",
    allowGoogle: true,
    translationHost: fakeHost,
    onEngineResolved: (info) => { fallbackEngine = info.engine },
  })
  assert(fallbackValue.startsWith("系统:"), `冷却时未回落系统引擎：${fallbackValue}`)
  assert(fallbackEngine === "system", `冷却时引擎回报异常：${fallbackEngine}`)
  assert(hostEngineCalled >= 1, "冷却时系统引擎未被调用")
  console.log(`[panel-google-4] ok engine=${fallbackEngine} calls=${hostEngineCalled}`)

  // 案例 5：installedOnly 硬闸不受 allowGoogle 影响（绝不宿主、绝不谷歌）。
  let gateHostCalls = 0
  let gateInstalledCalls = 0
  const gateHost = {
    async translateInstalledBatch() {
      gateInstalledCalls += 1
      throw new Error("语言包未安装")
    },
    async translate() {
      gateHostCalls += 1
      throw new Error("installedOnly 不得调用宿主 translate")
    },
    async translateBatch() {
      gateHostCalls += 1
      throw new Error("installedOnly 不得调用宿主 translateBatch")
    },
  } as unknown as Translation
  const gateStarted = Date.now()
  let gateError = ""
  let gateEngine = ""
  try {
    await translateText(`Installed-only gate with allowGoogle ${nonce()}.`, {
      sourceLanguageCode: "en",
      targetLanguageCode: "zh-Hans",
      engineMode: "system",
      allowGoogle: true,
      installedOnly: true,
      translationHost: gateHost,
      onEngineResolved: (info) => { gateEngine = info.engine },
    })
  } catch (reason) {
    gateError = reason instanceof Error ? reason.message : String(reason)
  }
  assert(gateError, "installedOnly 失败时没有抛错")
  assert(gateInstalledCalls >= 1, "installedOnly 未尝试已安装语言批量")
  assert(gateHostCalls === 0, `installedOnly 回退了宿主：hostCalls=${gateHostCalls}`)
  assert(gateEngine !== "google", `installedOnly 进了谷歌竞速：${gateEngine}`)
  assert(Date.now() - gateStarted < 1000, "installedOnly 未快速失败")
  console.log(`[panel-google-5] ok ${Date.now() - gateStarted}ms error=${gateError}`)

  // 案例 6：二次调用命中 system_only 内存缓存 0ms（用一段新文本先翻一次）。
  // 注：案例 4 已把谷歌置入冷却，这里的首次调用会走系统引擎；断言只验证
  // 「二次命中同一缓存、引擎标记与首次一致、耗时 0ms」。
  const repeatText = `Second pass should hit the in-memory cache ${nonce()}.`
  let firstEngine = "?"
  const firstPass = await translateText(repeatText, {
    sourceLanguageCode: "en",
    targetLanguageCode: "zh-Hans",
    engineMode: "system",
    allowGoogle: true,
    translationHost: slowHost,
    onEngineResolved: (info) => { firstEngine = info.engine },
  })
  assert(firstPass.trim().length > 0, "第一次调用未拿到译文")
  assert(firstEngine !== "?", "第一次调用没有回报引擎")
  const cachedStarted = Date.now()
  let cachedEngine = "?"
  const cachedValue = await translateText(repeatText, {
    sourceLanguageCode: "en",
    targetLanguageCode: "zh-Hans",
    engineMode: "system",
    allowGoogle: true,
    translationHost: slowHost,
    onEngineResolved: (info) => { cachedEngine = info.engine },
  })
  const cachedMs = Date.now() - cachedStarted
  assert(cachedValue === firstPass, "二次调用未命中同一缓存")
  assert(cachedEngine === firstEngine, `缓存命中引擎回报与首次不一致：${cachedEngine} vs ${firstEngine}`)
  assert(cachedMs < 300, `缓存命中未秒开：${cachedMs}ms`)
  console.log(`[panel-google-6] ok cached ${cachedMs}ms engine=${cachedEngine}`)

  Script.exit("system-panel-google ok")
}

void main().catch((reason) => {
  const message = reason instanceof Error ? reason.message : String(reason)
  console.log(`[panel-google] FAIL ${message}`)
  Script.exit(`system-panel-google failed: ${message}`)
})
