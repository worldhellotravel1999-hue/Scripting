import { Text, useEffect, useRef, useState } from "scripting"
import { safeTimeout } from "../core/guarded"
import { TYPEWRITER_LIMIT, commonPrefixBoundary, revealFrameEnds } from "../core/reveal-plan"

/**
 * 译文柔和渐显：
 * - 短文本（<= TYPEWRITER_LIMIT）：28ms 高频步进 + opacity 柔和溶解，
 *   避免旧版 interpolate 字形拉伸抖动与 46ms 卡顿感；
 * - 长文本（App Store 更新说明 / 应用说明可达 8000 字）：整段到位不做逐字重排，
 *   首次入场与流式分片追加均通过轻量计数驱动平滑淡入，避免生硬跳变。
 */
const REVEAL_INTERVAL_MS = 28
const GLYPH_FADE = Animation.smooth({ duration: 0.22 })
const ENTRANCE = Animation.smooth({ duration: 0.42 })
const CHUNK_FADE = Animation.smooth({ duration: 0.34 })

export function RevealingText(props: {
  text: string
  foregroundStyle?: JSX.IntrinsicAttributes["foregroundStyle"]
  gradientColors?: [string, string]
  lineSpacing?: number
  selectable?: boolean
}) {
  const [visibleText, setVisibleText] = useState("")
  const [chunkGen, setChunkGen] = useState(0)
  const currentText = useRef("")

  useEffect(() => {
    const target = props.text
    const previous = currentText.current
    const start = target.startsWith(previous) ? previous.length : commonPrefixBoundary(previous, target)
    const frames = revealFrameEnds(target, start)
    // 空帧表：已显示完整全文，或长文本整段柔和渐入（不做逐字重排）。
    if (!frames.length) {
      if (currentText.current !== target) {
        currentText.current = target
        setVisibleText(target)
        setChunkGen((gen) => gen + 1)
      }
      return
    }

    let step = 0
    let timer: ReturnType<typeof setTimeout>
    const revealNext = () => {
      const end = frames[step]
      step += 1
      const next = target.slice(0, end)
      currentText.current = next
      setVisibleText(next)
      if (step < frames.length) timer = safeTimeout(revealNext, REVEAL_INTERVAL_MS)
    }
    timer = safeTimeout(revealNext, 16)
    return () => clearTimeout(timer)
  }, [props.text])

  const mounted = visibleText.length > 0
  const animateGlyphs = mounted && props.text.length <= TYPEWRITER_LIMIT
  // 长文本用轻量递增计数代替全文字符串比对，既避免大字符串 diff 开销，
  // 又让流式分片追加时保持平滑过渡而不是硬切。
  const animationValue = !mounted ? 0 : animateGlyphs ? visibleText : chunkGen
  const activeAnimation = !mounted
    ? ENTRANCE
    : animateGlyphs
      ? GLYPH_FADE
      : chunkGen <= 1
        ? ENTRANCE
        : CHUNK_FADE

  return (
    <Text
      font="body"
      foregroundStyle={props.foregroundStyle}
      lineSpacing={props.lineSpacing}
      textSelection={props.selectable !== false}
      contentTransition="opacity"
      opacity={mounted ? 1 : 0}
      offset={{ x: 0, y: mounted ? 0 : 8 }}
      animation={{ animation: activeAnimation, value: animationValue }}
    >
      {visibleText}
    </Text>
  )
}
