// 端到端首翻耗时探针（2026-12-20，系统翻译面板 allowGoogle 改造验证）。
//
// 复刻 translation_ui_provider.tsx 的真实顺序：
//   1) provider.start 后立刻发车两条预热（谷歌 system_only + 已安装语言无 UI 批量）；
//   2) 面板挂载（卡片 translateText：engineMode="system" + allowGoogle）；
//   3) 记录首翻墙钟、引擎、原文语言。
//
// 与改造前的 3129ms（纯系统冷启动，见共享诊断日志）对比同一台机器、同一网络。
// 期望：谷歌健康时首翻明显低于原生冷启动；谷歌不可用时也不应比旧版更慢。
import { Script } from "scripting"
import { prewarmGoogleTranslation, prewarmSystemTranslation, translateText } from "../core/translate"
import { detectedAutoSourceLanguage } from "../core/source-language"
import { readSystemTranslationCacheEntry } from "../core/system-cache"

function nonce() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

async function main() {
  const text = `The settings screen now remembers the last selected language pair and keeps the layout stable on smaller phones. Probe ${nonce()}.`
  const detected = detectedAutoSourceLanguage(text)
  const host = new Translation()

  // 与 provider 同一套参数：源语言 auto + autoCorrect（面板默认口径）。
  const startedAt = Date.now()
  prewarmGoogleTranslation(text, {
    sourceLanguageCode: "auto",
    targetLanguageCode: "zh-Hans",
    autoCorrectSourceLanguage: true,
    systemOnly: true,
  })
  const systemPrewarm = prewarmSystemTranslation(text, {
    sourceLanguageCode: "auto",
    targetLanguageCode: "zh-Hans",
    autoCorrectSourceLanguage: true,
    translationHost: host,
  })
  const prewarmIssued = Date.now() - startedAt

  // 面板首帧挂载：与 debug 日志中的 card.firstEngine 同一调用。
  let engine = "?"
  let engineMs = -1
  const cardStartedAt = Date.now()
  const value = await translateText(text, {
    sourceLanguageCode: "auto",
    targetLanguageCode: "zh-Hans",
    autoCorrectSourceLanguage: true,
    engineMode: "system",
    allowGoogle: true,
    translationHost: host,
    isCancelled: () => false,
    onEngineResolved: (info) => { engine = info.engine; engineMs = info.durationMs },
  })
  const cardWall = Date.now() - cardStartedAt
  const prewarmResult = await systemPrewarm
  const cached = readSystemTranslationCacheEntry(text, detected || "auto", "zh-Hans")

  console.log(JSON.stringify({
    detected: detected || "auto",
    prewarmIssuedMs: prewarmIssued,
    systemPrewarm: { ok: prewarmResult.ok, ms: prewarmResult.durationMs, reason: prewarmResult.reason ?? null },
    firstEngine: engine,
    engineMs,
    cardWallMs: cardWall,
    translatedLength: value.length,
    cachedEngine: cached?.engine ?? null,
    baseline: "3129ms（改造前纯系统冷启动，2026-12-19 23:57 真机诊断）",
  }))

  if (!value.trim() || value === text) throw new Error("首翻未拿到译文")
  Script.exit(`panel-speed-e2e done（${cardWall}ms / ${engine}）`)
}

void main().catch((reason) => {
  const message = reason instanceof Error ? reason.message : String(reason)
  console.log(`[e2e] FAIL ${message}`)
  Script.exit(`panel-speed-e2e failed: ${message}`)
})
