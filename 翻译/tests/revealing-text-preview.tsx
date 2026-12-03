import { Script, Text, VStack, useEffect, useRef, useState, type ScreenshotMaker } from "scripting"
import { RevealingText } from "../views/revealing-text"

export default function RevealingTextPreview() {
  const shot = useRef<ScreenshotMaker>(null)
  const [text, setText] = useState("翻译文字正在逐渐显示")
  useEffect(() => {
    let captureTimer: ReturnType<typeof setTimeout> | undefined
    const updateTimer = setTimeout(() => {
      setText("翻译文字正在逐渐显示。每个字都会轻轻浮现，接下来到达的文字会自然接续上一段。")
      captureTimer = setTimeout(() => {
        const image = shot.current?.screenshot() ?? null
        const base64 = image?.toPNGBase64String()
        if (!base64) {
          Script.exit("Unable to capture the text reveal frame")
          return
        }
        Script.exit({
          structuredOutput: true,
          text: "App Store text during its reveal animation",
          content: [{ type: "image", mimeType: "image/png", base64 }],
        })
      }, 280)
    }, 280)
    return () => {
      clearTimeout(updateTimer)
      if (captureTimer !== undefined) clearTimeout(captureTimer)
    }
  }, [])
  return (
    <VStack screenshotRef={shot} alignment="leading" spacing={12} padding={24} frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "topLeading" }}>
      <Text font="title3">渐显测试</Text>
      <Text font="body">普通文本基准：{text}</Text>
      <RevealingText text={text} lineSpacing={4} />
    </VStack>
  )
}
