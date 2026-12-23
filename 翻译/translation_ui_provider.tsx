import { expandTranslationSheet, getTranslationSession, presentTranslationUI } from "./core/session"
import { loadPreferences, normalizeTargetSelection } from "./core/preferences"
import { prewarmGoogleTranslation, prewarmSystemTranslation } from "./core/translate"
import { TranslationPanel } from "./views/translation-panel"

const session = getTranslationSession()
const inputText = session.inputText || ""
if (inputText.length > 500) expandTranslationSheet()

// 预热在 present 之前发车，与面板首帧渲染重叠：
// 1) 谷歌快路径先发车（写 system_only 命名空间 + 跨进程缓存），卡片在途表优先共享；
// 2) 已安装语言无 UI 批量并行预热（installedOnly 硬闸，绝不回退宿主）。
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
  })
}

presentTranslationUI(
  <TranslationPanel
    inputText={inputText}
    allowsReplacement={session.allowsReplacement}
  />,
)
