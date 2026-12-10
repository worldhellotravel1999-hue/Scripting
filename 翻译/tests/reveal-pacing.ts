import { Script } from "scripting"
import {
  MAX_REVEAL_STEPS,
  TYPEWRITER_LIMIT,
  commonPrefixBoundary,
  revealFrameEnds,
} from "../core/reveal-plan"
import { fontTextHTML } from "../core/font-text-html"

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message)
}

function graphemeSafe(text: string, end: number) {
  const segmenter = new Intl.Segmenter()
  const boundaries = new Set<number>([text.length])
  for (const item of segmenter.segment(text)) boundaries.add(item.index)
  return boundaries.has(end)
}

async function run() {
  // 1) 长文本必须不逐字：App Store 长说明的「瀑布式」卡顿就是逐帧重排整篇。
  const long = "长".repeat(TYPEWRITER_LIMIT + 1)
  assert(revealFrameEnds(long, 0).length === 0, "长译文仍在逐字拆帧")

  // 2) 短文本逐字：帧数有界、单调递增、最后一帧正好到全文。
  const short = "翻译文字正在逐渐显示，每一段都会轻轻浮现。"
  const frames = revealFrameEnds(short, 0)
  assert(frames.length > 1, "短译文没有逐字渐显")
  assert(frames.length <= MAX_REVEAL_STEPS, `短译文拆了 ${frames.length} 帧，超过上限`)
  assert(frames[frames.length - 1] === short.length, "逐字渐显没有到全文")
  assert(frames.every((end, index) => end > 0 && (index === 0 || end > frames[index - 1])), "逐字帧未单调递增")
  assert(frames.every((end) => graphemeSafe(short, end)), "逐字帧切断了字形簇")

  // 3) 同一目标重复渲染不应重新播放。
  assert(revealFrameEnds(short, short.length).length === 0, "已完成的译文又重播了一次逐字")

  // 4) 流式续写：只从共同前缀之后开始渐显。
  const grown = `${short}新增内容`
  const start = commonPrefixBoundary(short, grown)
  assert(start === short.length, "续写没有从共同前缀边界开始")
  const grownFrames = revealFrameEnds(grown, start)
  assert(grownFrames.length > 0, "续写没有逐字渐显")
  assert(grownFrames[grownFrames.length - 1] === grown.length, "续写没有到全文")
  assert(grownFrames.every((end) => end > start), "续写帧回退到了旧文本里")

  // 5) emoji / 组合字符不被拆开。
  const emoji = "译文👨‍👩‍👧‍👦A\u0301渐显"
  const emojiFrames = revealFrameEnds(emoji, 0)
  assert(emojiFrames.every((end) => graphemeSafe(emoji, end)), "emoji 帧切断了字形簇")
  assert(emojiFrames[emojiFrames.length - 1] === emoji.length, "emoji 文本没有完整渐显")

  // 6) 字体 WebView 必须用同一阈值，否则两条渲染路径会再次分叉。
  const html = fontTextHTML({
    filename: "00000000-0000-0000-0000-000000000000.ttf",
    format: "truetype",
    size: 17,
    editable: false,
    flat: true,
    text: "",
  })
  assert(
    html.includes(`plainSuffixLength: ${TYPEWRITER_LIMIT}`),
    "字体 WebView 的长文本阈值与原生 RevealingText 不一致",
  )
  assert(html.includes("lingoRevealOptions"), "字体 WebView 没有接上长文本一次淡入的选项")

  console.log(`PASS: reveal pacing (${frames.length} frames, long => instant)`)
}

void run().then(
  () => Script.exit("PASS"),
  error => {
    console.error(String(error))
    Script.exit("FAIL")
  },
)
