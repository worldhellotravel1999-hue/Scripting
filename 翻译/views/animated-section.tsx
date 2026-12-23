import { VStack, useEffect, useState } from "scripting"
import { safeTimeout } from "../core/guarded"

/**
 * AnimatedSection — 区块级联入场动画包装。
 * 内容就绪后按紧凑阶梯依次淡入 + 轻盈上滑，减少等待感。
 */
export function AnimatedSection(props: {
  index: number
  children?: any
}) {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = safeTimeout(() => setShown(true), 30 + Math.min(props.index, 6) * 55)
    return () => clearTimeout(timer)
  }, [])

  return (
    <VStack
      alignment="leading"
      spacing={0}
      frame={{ maxWidth: "infinity", alignment: "leading" as any }}
      opacity={shown ? 1 : 0}
      offset={{ x: 0, y: shown ? 0 : 10 }}
      animation={{ animation: Animation.spring({ response: 0.44, dampingFraction: 0.9 }), value: shown }}
    >
      {props.children}
    </VStack>
  )
}
