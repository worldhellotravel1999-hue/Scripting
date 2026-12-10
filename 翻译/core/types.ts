export type LanguageOption = {
  code: string
  label: string
  promptName: string
}

export type TranslationPreferences = {
  defaultTargetLanguageCode: string
  defaultTargetLanguageCodes: string[]
  defaultSourceLanguageCode: string
}

export type TranslationRequest = {
  sourceText: string
  sourceLanguageCode: string
  targetLanguageCode: string
  isCancelled?: () => boolean
  /** 用户主动打开的内容可优先于后台/首屏内容进入系统翻译队列。 */
  priority?: number
  /** 长更新说明逐段调用批量接口，避免整篇 batch 卡住。 */
  preferSequential?: boolean
  /** 系统翻译扩展：优先使用已安装语言的无 UI 翻译，失败回退宿主 Translation。 */
  preferInstalled?: boolean
  /** 预热：只允许已安装语言路径，失败直接结束，不在界面外触发下载提示。 */
  installedOnly?: boolean
}

export type TranslationResult = {
  translatedText: string
}
