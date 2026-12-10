import { Text, useEffect, useRef, useState } from "scripting"
import { safeTimeout } from "../core/guarded"
import { TYPEWRITER_LIMIT, commonPrefixBoundary, revealFrameEnds } from "../core/reveal-plan"

/**
 * 逐字渐显只用于短文本（标题、短句、一句话的译文）。
 *
 * 长文本（应用说明 / 更新说明可达 8000 字）绝不再逐字回吐：流式进度每来一帧
 * 都要由 SwiftUI 重排整篇，再叠加 contentTransition 的整段插值，长文本就会
 * 「瀑布式」卡顿。长文本改为整段一次到位，只在首次出现时做一次容器淡入，
 * 与 GitHub 页面「段落级 CSS 淡入、不做逐字」的做法保持一致。
 * 阈值与帧数规划见 core/reveal-plan.ts。
 */
const REVEAL_INTERVAL_MS = 46
/** 单个字形块的浮现：与 46ms 的帧间隔错开，形成连续的「生长」而非硬切。 */
const GLYPH_FADE = Animation.smooth({ duration: 0.26 })
const ENTRANCE = Animation.smooth({ duration: 0.24 })

export function RevealingText(props: {
  text: string
  foregroundStyle?: JSX.IntrinsicAttributes["foregroundStyle"]
  gradientColors?: [string, string]
  lineSpacing?: number
  selectable?: boolean
}) {
  const [visibleText, setVisibleText] = useState("")
  const currentText = useRef("")

  useEffect(() => {
    const target = props.text
    const previous = currentText.current
    const start = target.startsWith(previous) ? previous.length : commonPrefixBoundary(previous, target)
    const frames = revealFrameEnds(target, start)
    // 空帧表：已显示完整全文，或长文本整段一次到位（不做逐字重排）。
    if (!frames.length) {
      currentText.current = target
      setVisibleText(target)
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
  // 只有短文本的逐字回吐需要 contentTransition 去插值；长文本整段替换时
  // 保留它会让每次进度都插值整篇（App Store 长说明的白屏/卡顿来源）。
  const animateGlyphs = mounted && props.text.length <= TYPEWRITER_LIMIT
  /**
   * animation(value:) 必须跟着真正变化的内容走。
   * 旧实现写的是 `value: mounted ? "entered" : visibleText`——挂载后恒为
   * "entered"，于是每个字形帧都没有动画驱动，只能是硬切（「生硬吐字」）。
   * 长文本用固定 "shown" 作值，避免每帧比较几千字的字符串。
   */
  const animationValue = !mounted ? "" : animateGlyphs ? visibleText : "shown"

  return (
    <Text
      font="body"
      foregroundStyle={props.foregroundStyle}
      lineSpacing={props.lineSpacing}
      textSelection={props.selectable !== false}
      contentTransition={animateGlyphs ? "interpolate" : undefined}
      opacity={mounted ? 1 : 0.01}
      offset={{ x: 0, y: mounted ? 0 : 4 }}
      scaleEffect={{ x: mounted ? 1 : 0.99, y: mounted ? 1 : 0.99, anchor: "topLeading" }}
      animation={{ animation: animateGlyphs ? GLYPH_FADE : ENTRANCE, value: animationValue }}
    >
      {visibleText}
    </Text>
  )
}
