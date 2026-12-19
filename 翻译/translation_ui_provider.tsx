import { expandTranslationSheet, getTranslationSession, presentTranslationUI } from "./core/session"
import { loadPreferences, normalizeTargetSelection } from "./core/preferences"
import { prewarmGoogleTranslation, prewarmSystemTranslation } from "./core/translate"
import { recordDiag } from "./core/diag"
import { TranslationPanel } from "./views/translation-panel"

const session = getTranslationSession()
const inputText = session.inputText || ""
if (inputText.length > 500) expandTranslationSheet()
recordDiag("provider.start", { length: inputText.length, replacement: session.allowsReplacement })

// 系统翻译面板以系统 Translation 为底座，并开启 allowGoogle 让谷歌快路径与
// 系统引擎竞速/兜底：纯系统首次翻译要等原生冷启动 1.5–3s，本机谷歌端点正常时
// 热路径 0.5–0.8s。谷歌失败/冷却时自动回落到原来的系统引擎，行为不变。
//
// 预热在 present 之前发车，与面板首帧渲染重叠：
// 1) 谷歌快路径先发车（写 system_only 命名空间 + 跨进程缓存），卡片的在途表
//    优先共享这一份；
// 2) 已安装语言无 UI 批量继续预热（installedOnly 硬闸：语言包未装立即失败，
//    绝不回退宿主，不会在界面外弹下载提示）；谷歌被限流时它也接管首翻。
// 卡片挂载后首片通常直接命中在途任务或跨进程缓存。
//
// 注：面板模块保持静态导入（实测该模块求值 73ms），保证 present 同步执行、
// 不会出现空白首帧；动态导入省的这几十毫秒与真正瓶颈（宿主挂起）无关。
if (inputText.trim()) {
  const preferences = loadPreferences()
  const targets = normalizeTargetSelection(
    preferences.defaultTargetLanguageCodes,
    preferences.defaultSourceLanguageCode,
  )
  prewarmGoogleTranslation(inputText, {
    sourceLanguageCode: preferences.defaultSourceLanguageCode,
    targetLanguageCode: targets[0],
    autoCorrectSourceLanguage: true,
    systemOnly: true,
  })
  void prewarmSystemTranslation(inputText, {
    sourceLanguageCode: preferences.defaultSourceLanguageCode,
    targetLanguageCode: targets[0],
    autoCorrectSourceLanguage: true,
  }).then((result) => {
    // 结果只用于诊断：哪一步慢、语言包是否可用、是否只做了样本唤醒。
    recordDiag("provider.prewarm", {
      ok: result.ok,
      ms: result.durationMs,
      shortText: result.shortText,
      reason: result.reason,
    })
  })
}

presentTranslationUI(
  <TranslationPanel
    inputText={inputText}
    allowsReplacement={session.allowsReplacement}
  />,
)
recordDiag("provider.presented")
