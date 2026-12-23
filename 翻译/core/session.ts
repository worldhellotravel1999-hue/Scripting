declare const TranslationUIProvider: {
  readonly inputText: string | null
  readonly allowsReplacement: boolean
  present(node: any): void
  expandSheet?(): void
  finish(translation?: string | null): void
}

import { flushSystemTranslationCache } from "./system-cache"

export function getTranslationSession() {
  return {
    inputText: TranslationUIProvider.inputText,
    allowsReplacement: TranslationUIProvider.allowsReplacement,
  }
}

export function presentTranslationUI(node: any) {
  TranslationUIProvider.present(node)
}

export function expandTranslationSheet() {
  try { TranslationUIProvider.expandSheet?.() } catch {}
}

export function finishTranslation(value?: string | null) {
  // 会话结束前把排队中的跨进程译文落盘：下一次选中同一段文字才能秒开。
  try { flushSystemTranslationCache() } catch {}
  TranslationUIProvider.finish(value)
}
