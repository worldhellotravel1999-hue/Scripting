/**
 * 译文渐显的节奏规划（纯逻辑，不碰 UI，可在普通脚本里单测）。
 *
 * views/revealing-text.tsx 的原生 Text 与 core/font-text-html.ts 的字体
 * WebView 共用同一套阈值；core/web-text-reveal.ts 的 plainSuffixLength
 * 就是从这里对过去的。
 */

/** 逐字渐显的字符上限；更长的译文整段一次到位。 */
export const TYPEWRITER_LIMIT = 160
/** 一轮逐字回吐最多分几帧。帧越少每次重排的字越多，整体反而更稳。 */
export const MAX_REVEAL_STEPS = 16

export type RevealSegment = { segment: string; index: number }

const segmenter: Intl.Segmenter | null = typeof Intl.Segmenter === "function" ? new Intl.Segmenter() : null

export function revealSegments(text: string): RevealSegment[] {
  return segmenter
    ? Array.from(segmenter.segment(text), item => ({ segment: item.segment, index: item.index }))
    : Array.from(text).map((segment, index) => ({ segment, index }))
}

export function commonPrefixBoundary(previous: string, next: string) {
  const limit = Math.min(previous.length, next.length)
  let index = 0
  while (index < limit && previous[index] === next[index]) index += 1
  if (index === next.length || !segmenter) return index
  return segmenter.segment(next).containing(index)?.index ?? index
}

/**
 * 逐字渐显每一帧应显示到的绝对字符偏移（按 grapheme 边界切）。
 *
 * 返回空数组 = 这一轮不要逐字、整段一次到位：
 * - 已经显示完整全文（start >= 长度）；
 * - 目标超过 TYPEWRITER_LIMIT —— 长译文逐帧重排整篇就是「瀑布式」卡顿。
 */
export function revealFrameEnds(text: string, start: number): number[] {
  if (start >= text.length) return []
  if (text.length > TYPEWRITER_LIMIT) return []
  const remainder = revealSegments(text.slice(start))
  if (!remainder.length) return []
  const groupSize = Math.max(1, Math.ceil(remainder.length / MAX_REVEAL_STEPS))
  const steps: number[] = []
  for (let index = groupSize; index <= remainder.length; index += groupSize) steps.push(index)
  if (steps[steps.length - 1] !== remainder.length) steps.push(remainder.length)
  return steps.map((end) => start + remainder[end - 1].index + remainder[end - 1].segment.length)
}
