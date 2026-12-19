// 验证 installedOnly 硬闸（2026-12-14 首翻卡顿修复）：
// 1) 已安装语言批量失败时，installedOnly 请求必须快速失败，且**绝不回退宿主**
//    translate / translateBatch（宿主在扩展冷启动阶段可能挂十几秒并独占并发槽，
//    正是「第一次翻译很慢、第二次忽然正常」的根因）；
// 2) 源语言不明确（auto）时同样快速失败、不触达宿主；
// 3) prewarmSystemTranslation 永不抛错，只返回诊断结果。
import { Script } from "scripting"
import { detectedAutoSourceLanguage } from "../core/source-language"
import { prewarmSystemTranslation, translateText } from "../core/translate"

// 测试进程不依赖真实共享存储（避免污染用户的跨进程缓存）。
;(globalThis as any).Storage = { get: () => null, set: () => {}, remove: () => {} }

function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message)
}

function nonce() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

async function main() {
  let hostCalls = 0
  let installedCalls = 0
  const host = {
    async translateInstalledBatch() {
      installedCalls += 1
      // 最常见的真实失败：语言包未下载 / 系统不支持。
      throw new Error("语言包未安装")
    },
    async translate() {
      hostCalls += 1
      throw new Error("installedOnly 不得调用宿主 translate")
    },
    async translateBatch() {
      hostCalls += 1
      throw new Error("installedOnly 不得调用宿主 translateBatch")
    },
  } as unknown as Translation

  // 案例 1：installedOnly 短文本 —— installed 失败即终态。
  const started = Date.now()
  let error = ""
  try {
    await translateText(`Prewarm gate probe ${nonce()}.`, {
      sourceLanguageCode: "en",
      targetLanguageCode: "zh-Hans",
      engineMode: "system",
      installedOnly: true,
      translationHost: host,
    })
  } catch (reason) {
    error = reason instanceof Error ? reason.message : String(reason)
  }
  const elapsed = Date.now() - started
  assert(error, "installedOnly 失败时没有抛错")
  assert(installedCalls >= 1, `没有尝试已安装语言批量：${installedCalls}`)
  assert(hostCalls === 0, `installedOnly 回退了宿主 Translation：hostCalls=${hostCalls}`)
  assert(elapsed < 2000, `installedOnly 未快速失败：${elapsed}ms`)
  console.log(`[gate-1] ok ${elapsed}ms error=${error}`)

  // 案例 2：源语言 auto（检测不出）—— installedOnly 必须直接失败。
  const autoStarted = Date.now()
  let autoError = ""
  try {
    await translateText(`12345 67890 ${nonce()}`, {
      sourceLanguageCode: "auto",
      targetLanguageCode: "zh-Hans",
      engineMode: "system",
      installedOnly: true,
      translationHost: host,
    })
  } catch (reason) {
    autoError = reason instanceof Error ? reason.message : String(reason)
  }
  const autoElapsed = Date.now() - autoStarted
  assert(autoError, "auto 源语言的 installedOnly 没有抛错")
  assert(hostCalls === 0, `auto installedOnly 回退了宿主：hostCalls=${hostCalls}`)
  assert(autoElapsed < 2000, `auto installedOnly 未快速失败：${autoElapsed}ms`)
  console.log(`[gate-2] ok ${autoElapsed}ms error=${autoError}`)

  // 案例 3：预热函数只回报结果，不抛错、不触达宿主（用替身，不跑真实引擎）。
  const prewarmHost = {
    async translateInstalledBatch(request: { texts: string[] }) {
      return request.texts.map((text) => `P:${text}`)
    },
    async translate() {
      hostCalls += 1
      throw new Error("预热不得调用宿主 translate")
    },
    async translateBatch() {
      hostCalls += 1
      throw new Error("预热不得调用宿主 translateBatch")
    },
  } as unknown as Translation
  const callsBefore = hostCalls
  const prewarm = await prewarmSystemTranslation(`Prewarm result probe ${nonce()}.`, {
    sourceLanguageCode: "en",
    targetLanguageCode: "zh-Hans",
    translationHost: prewarmHost,
  })
  assert(prewarm && typeof prewarm.ok === "boolean", "预热没有返回诊断结果")
  assert(prewarm.ok, `预热没有走已安装语言批量：${prewarm.reason ?? "-"}`)
  assert(typeof prewarm.durationMs === "number" && prewarm.durationMs >= 0, "预热耗时异常")
  assert(hostCalls === callsBefore, "预热回退了宿主 Translation")
  console.log(`[gate-3] ok ok=${prewarm.ok} ms=${prewarm.durationMs} reason=${prewarm.reason ?? "-"}`)

  // 案例 4：预热与卡片首翻的缓存键必须对齐（首翻秒开的关键）。
  // 面板默认源语言是 auto：预热必须按卡片同一套口径把原文语言敲定，
  // 否则预热会以「需要明确的原文语言」失败，卡片首翻又回到慢路径。
  let probeInstalled = 0
  let probeHost = 0
  const installedHost = {
    async translateInstalledBatch(request: { texts: string[] }) {
      probeInstalled += 1
      return request.texts.map((text) => `I:${text}`)
    },
    async translate() {
      probeHost += 1
      throw new Error("不应触达宿主 translate")
    },
    async translateBatch() {
      probeHost += 1
      throw new Error("不应触达宿主 translateBatch")
    },
  } as unknown as Translation
  // 固定英文句子（不带 nonce）：自动语言识别的置信度对随机后缀敏感，
  // 带 nonce 时偶尔判不出英文，会让本案例变成「随机跳过」。
  const shareText = "The settings screen now remembers the last selected language pair."
  assert(detectedAutoSourceLanguage(shareText) === "en", "语言识别探测失效，无法验证缓存键对齐")
  const prewarmed = await prewarmSystemTranslation(shareText, {
    sourceLanguageCode: "auto",
    targetLanguageCode: "zh-Hans",
    autoCorrectSourceLanguage: true,
    translationHost: installedHost,
  })
  assert(prewarmed.ok, `预热失败，无法验证缓存键对齐：${prewarmed.reason ?? "-"}`)
  {
    assert(probeInstalled >= 1, "预热没有走已安装语言批量")
    const cardStart = Date.now()
    const cardValue = await translateText(shareText, {
      sourceLanguageCode: "auto",
      targetLanguageCode: "zh-Hans",
      autoCorrectSourceLanguage: true,
      engineMode: "system",
      translationHost: installedHost,
      isCancelled: () => false,
    })
    const cardMs = Date.now() - cardStart
    assert(cardValue.startsWith("I:"), `卡片首翻未命中预热：${cardValue.slice(0, 12)}`)
    assert(probeHost === 0, `卡片首翻触达了宿主：hostCalls=${probeHost}`)
    assert(cardMs < 300, `卡片首翻未秒开：${cardMs}ms`)
    console.log(`[gate-4] ok 预热命中卡片首翻 ${cardMs}ms installedCalls=${probeInstalled}`)
  }

  // 案例 5：installedOnly 必须独立成立——即使调用方没传 engineMode，
  // 也不能退化成谷歌竞速/宿主回退（硬闸只看 installedOnly）。
  // 本宿主里谷歌是健康的（见 screen-lines-race）：若它真进了竞速，会正常返回
  // 译文而不是抛出「语言包未安装」，所以「抛错 + 0ms」本身就证明没碰谷歌。
  const onlyStarted = Date.now()
  let onlyError = ""
  let onlyEngine = ""
  try {
    await translateText(`Installed-only flag probe ${nonce()}.`, {
      sourceLanguageCode: "en",
      targetLanguageCode: "zh-Hans",
      installedOnly: true,
      translationHost: host,
      onEngineResolved: (info) => { onlyEngine = info.engine },
    })
  } catch (reason) {
    onlyError = reason instanceof Error ? reason.message : String(reason)
  }
  const onlyElapsed = Date.now() - onlyStarted
  assert(onlyError, "单独 installedOnly 失败时没有抛错")
  assert(hostCalls === 0, `单独 installedOnly 回退了宿主：hostCalls=${hostCalls}`)
  assert(onlyElapsed < 2000, `单独 installedOnly 未快速失败：${onlyElapsed}ms`)
  assert(onlyEngine !== "google", `单独 installedOnly 启动了谷歌引擎：${onlyEngine}`)
  console.log(`[gate-5] ok ${onlyElapsed}ms error=${onlyError}`)

  Script.exit("system-prewarm-gate ok")
}

void main().catch((reason) => {
  const message = reason instanceof Error ? reason.message : String(reason)
  console.log(`[gate] FAIL ${message}`)
  Script.exit(`system-prewarm-gate failed: ${message}`)
})
