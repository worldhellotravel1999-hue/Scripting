import { Text, useEffect, useRef, useState } from "scripting"
import { safeTimeout } from "../core/guarded"

type Segment = { segment: string; index: number }
const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter() : null
const REVEAL_INTERVAL_MS = 18
const MAX_REVEAL_STEPS = 72
const ENTRANCE = Animation.smooth({ duration: 0.34 })

function splitText(text: string): Segment[] {
  return segmenter
    ? Array.from(segmenter.segment(text), item => ({ segment: item.segment, index: item.index }))
    : Array.from(text).map((segment, index) => ({ segment, index }))
}

function commonPrefixBoundary(previous: string, next: string) {
  const limit = Math.min(previous.length, next.length)
  let index = 0
  while (index < limit && previous[index] === next[index]) index += 1
  if (index === next.length || !segmenter) return index
  return segmenter.segment(next).containing(index)?.index ?? index
}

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
    if (start === target.length) {
      currentText.current = target
      setVisibleText(target)
      return
    }

    const remainder = splitText(target.slice(start))
    const groupSize = Math.max(1, Math.ceil(remainder.length / MAX_REVEAL_STEPS))
    const ends: number[] = []
    for (let index = groupSize; index <= remainder.length; index += groupSize) ends.push(index)
    if (ends[ends.length - 1] !== remainder.length) ends.push(remainder.length)
    let step = 0
    let timer: ReturnType<typeof setTimeout>
    const revealNext = () => {
      step += 1
      const end = step >= ends.length ? remainder.length : ends[step - 1]
      const next = target.slice(0, start + (remainder[end - 1]?.index ?? 0) + (remainder[end - 1]?.segment.length ?? 0))
      currentText.current = next
      setVisibleText(next)
      if (step < ends.length) timer = safeTimeout(revealNext, REVEAL_INTERVAL_MS)
    }
    timer = safeTimeout(revealNext, 16)
    return () => clearTimeout(timer)
  }, [props.text])

  const mounted = visibleText.length > 0
  return (
    <Text
      font="body"
      foregroundStyle={props.foregroundStyle}
      lineSpacing={props.lineSpacing}
      textSelection={props.selectable !== false}
      contentTransition="interpolate"
      opacity={mounted ? 1 : 0.01}
      offset={{ x: 0, y: mounted ? 0 : 5 }}
      scaleEffect={{ x: mounted ? 1 : 0.985, y: mounted ? 1 : 0.985, anchor: "topLeading" }}
      animation={{ animation: mounted ? ENTRANCE : Animation.smooth({ duration: 0.18 }), value: mounted ? "entered" : visibleText }}
    >
      {visibleText}
    </Text>
  )
}
