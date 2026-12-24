import { Script } from "scripting"
import {
  PROBE_SKELETON, SEG_A, SEG_BACKSLASH, SEG_B, SEG_C, SEG_D, SEG_E, SEG_F, SEG_G, SEG_SLASH,
  clockLockFrame, clockProbeFrame, sevenSegmentKind, sevenSegmentMask, sevenSegmentWeight, wrapClockLines,
} from "../utils/seven_segment"
import { formatIPAddress } from "../utils/ip"

const failures: string[] = []
let passed = 0
function check(name: string, assertion: () => boolean) {
  try {
    if (!assertion()) throw new Error("断言失败")
    passed++
  } catch (error) { failures.push(`${name}: ${String(error)}`) }
}

check("0~9 七段字形标准掩码", () => {
  const all7 = SEG_A | SEG_B | SEG_C | SEG_D | SEG_E | SEG_F | SEG_G
  const expected = [all7 ^ SEG_G, SEG_B | SEG_C, SEG_A | SEG_B | SEG_D | SEG_E | SEG_G, all7 ^ SEG_E ^ SEG_F,
    SEG_F | SEG_G | SEG_B | SEG_C, SEG_A | SEG_F | SEG_C | SEG_D | SEG_G, all7 ^ SEG_B,
    SEG_A | SEG_B | SEG_C, all7, all7 ^ SEG_E]
  return expected.every((mask, digit) => sevenSegmentMask(String(digit)) === mask)
})
check("IPv6 十六进制 A-F 字形支持大小写", () =>
  ["a", "b", "c", "d", "e", "f"].every((ch, idx) => sevenSegmentMask(ch) === sevenSegmentMask("ABCDEF"[idx])
    && sevenSegmentMask(ch) !== 0))
check("分隔点冒号本身不带七段笔段", () => sevenSegmentMask(".") === 0 && sevenSegmentMask(":") === 0
  && sevenSegmentKind(".") === "dot" && sevenSegmentKind(":") === "colon")
check("隐私 x 是两条交叉斜段而非普通数字", () => {
  const x = sevenSegmentMask("x")
  return x === (SEG_SLASH | SEG_BACKSLASH) && sevenSegmentKind("x") === "digit"
})
check("斜杠点亮单斜段", () => sevenSegmentMask("/") === SEG_SLASH && sevenSegmentKind("/") === "slash")
check("未知字符与占位横线安全处理", () => sevenSegmentMask("!") === 0
  && sevenSegmentKind("—") === "dash" && sevenSegmentMask("—") === SEG_G)
check("隐私 IPv4 输出每个字符均可绘制", () => {
  const text = formatIPAddress("192.168.1.25", true)
  return text === "192.168.x.x" && Array.from(text).every(ch => sevenSegmentKind(ch) !== "space")
})
check("隐私 IPv6 含斜杠冒号字形齐全", () => {
  const text = formatIPAddress("2001:db8::1234", true)
  return text === "2001:0db8:0000:0000::/64"
    && Array.from(text).every(ch => ch === ":" || sevenSegmentKind(ch) !== "space")
})
check("排版权重有限且分隔符窄于数字", () =>
  sevenSegmentWeight("5") === 1 && sevenSegmentWeight(":") < 1 && sevenSegmentWeight(".") < 1)

check("探测跳字帧永不锁定且长度恒定", () => {
  const a = clockProbeFrame(0), b = clockProbeFrame(1)
  return !a.settled && !b.settled && Array.from(a.text).length === Array.from(PROBE_SKELETON).length
    && Array.from(b.text).length === Array.from(PROBE_SKELETON).length
    && a.text !== b.text
})
check("探测相邻跳字帧不是单调递增滚轮", () => {
  let nonLinear = 0
  for (let step = 0; step < 60; step++) {
    const prev = Number(Array.from(clockProbeFrame(step).text).filter(c => /\d/.test(c))[0])
    const next = Number(Array.from(clockProbeFrame(step + 1).text).filter(c => /\d/.test(c))[0])
    if (next !== (prev + 1) % 10) nonLinear++
  }
  return nonLinear > 45
})
check("手动查询前奏阶段全部数字位都在跳字", () => {
  const target = "203.0.113.45"
  const frame = clockLockFrame(target, 2, 4, 13)
  return !frame.settled && frame.lockedCount === 0
    && Array.from(frame.text).length === Array.from(target).length
    && frame.text !== target
})
check("锁定从左到右单调推进", () => {
  const target = "198.51.100.7"
  let prevLocked = -1
  for (let step = 0; step < 18; step++) {
    const frame = clockLockFrame(target, step, 2, 15)
    if (frame.lockedCount < prevLocked || frame.lockedCount > Array.from(target).length) return false
    // 已锁定的前缀字符必须与目标完全一致。
    const tChars = Array.from(target), fChars = Array.from(frame.text)
    for (let i = 0; i < frame.lockedCount; i++) {
      if (fChars[i] !== tChars[i]) return false
    }
    prevLocked = frame.lockedCount
  }
  return prevLocked > 0
})
check("跳字帧只含数字、分隔符或目标原分隔符，绝不出现负号", () => {
  const target = "2001:db8::/64"
  for (let step = 0; step < 40; step++) {
    for (const ch of clockProbeFrame(step).text) {
      if (!/[0-9.]/.test(ch)) return false
    }
    for (const ch of clockLockFrame(target, step, 4, 20).text) {
      if (!/[0-9a-f:x/]/.test(ch)) return false
    }
  }
  return true
})
check("锁定完成后精确等于目标文本且 settled", () => {
  const target = "192.0.x.x"
  const frame = clockLockFrame(target, 20, 4, 13)
  return frame.settled && frame.text === target && frame.separatorLit
})
check("锁定过程中槽位数与目标完全一致", () => {
  const target = "2001:0db8:0000:0000::/64"
  for (let step = 0; step < 16; step++) {
    if (Array.from(clockLockFrame(target, step, 3, 11).text).length !== Array.from(target).length) return false
  }
  return true
})
check("锁定完成前隐私字符位置不出现乱码分隔符", () => {
  const target = "8.8.x.x"
  for (let step = 0; step < 17; step++) {
    for (const ch of clockLockFrame(target, step, 4, 13).text) {
      if (sevenSegmentKind(ch) === "space") return false
    }
  }
  return true
})

check("IPv4 单行排布不折行", () => {
  const lines = wrapClockLines("192.168.x.x", 16.5)
  return lines.length === 1 && lines[0] === "192.168.x.x"
})
check("长 IPv6 自动折成多行且拼接还原原文、不切断十六进制段", () => {
  const text = "2001:0db8:0000:0000::/64"
  const lines = wrapClockLines(text, 13.8)
  return lines.length >= 2 && lines.length <= 3 && lines.join("") === text
    && lines.every(line => !line.startsWith(":") && !line.startsWith(".")
      && line.split(":")[0].length <= 4)
})
check("IPv6 隐私长地址断行都在冒号后且 \"::/64\" 不拆散", () => {
  const lines = wrapClockLines("2001:0db8:0000:0000::/64", 13.8)
  return lines.length === 2 && lines[0].endsWith(":") && lines[1].includes("::/64")
})
check("空文本折行兜底为占位横线", () => wrapClockLines("", 16.5).join("") === "—")

Script.exit({ passed, failed: failures.length, failures, offline: true })
