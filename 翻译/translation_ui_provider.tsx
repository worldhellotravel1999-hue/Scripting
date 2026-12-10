import { expandTranslationSheet, getTranslationSession, presentTranslationUI } from "./core/session"
import { loadPreferences, normalizeTargetSelection } from "./core/preferences"
import { prewarmSystemTranslation } from "./core/translate"
import { TranslationPanel } from "./views/translation-panel"

const session = getTranslationSession()
const inputText = session.inputText || ""
if (inputText.length > 500) expandTranslationSheet()
// 系统翻译扩展固定使用系统 Translation 引擎，不产生任何谷歌请求。
// 启动时先用「已安装语言」的无 UI 翻译预热首条短文本：它与扩展冷启动、
// 面板呈现重叠，卡片挂载后可直接命中；语言包未安装时静默失败，不弹下载提示。
if (inputText.trim()) {
  const preferences = loadPreferences()
  const targets = normalizeTargetSelection(
    preferences.defaultTargetLanguageCodes,
    preferences.defaultSourceLanguageCode,
  )
  prewarmSystemTranslation(inputText, {
    sourceLanguageCode: preferences.defaultSourceLanguageCode,
    targetLanguageCode: targets[0],
    autoCorrectSourceLanguage: true,
  })
}
presentTranslationUI(
  <TranslationPanel
    inputText={inputText}
    allowsReplacement={session.allowsReplacement}
  />
)
