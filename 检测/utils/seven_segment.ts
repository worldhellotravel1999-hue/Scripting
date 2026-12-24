/**
 * 七段数码管字形与跳字→锁定纯逻辑。
 * 不依赖 Canvas 或 React，既可离线单元测试，也由页面电子钟组件直接驱动。
 *
 * 段编号：a(上) b(右上) c(右下) d(下) e(左下) f(左上) g(中)
 * 额外斜段：slash(/) 与 backslash(\)，两者同时点亮组成隐私字符 x 的交叉斜段。
 */

export const SEG_A = 1
export const SEG_B = 2
export const SEG_C = 4
export const SEG_D = 8
export const SEG_E = 16
export const SEG_F = 32
export const SEG_G = 64
export const SEG_SLASH = 128
export const SEG_BACKSLASH = 256

const MASK_0 = SEG_A | SEG_B | SEG_C | SEG_D | SEG_E | SEG_F
const MASK_1 = SEG_B | SEG_C
const MASK_2 = SEG_A | SEG_B | SEG_G | SEG_E | SEG_D
const MASK_3 = SEG_A | SEG_B | SEG_C | SEG_D | SEG_G
const MASK_4 = SEG_F | SEG_G | SEG_B | SEG_C
const MASK_5 = SEG_A | SEG_F | SEG_G | SEG_C | SEG_D
const MASK_6 = SEG_A | SEG_F | SEG_G | SEG_E | SEG_C | SEG_D
const MASK_7 = SEG_A | SEG_B | SEG_C
const MASK_8 = SEG_A | SEG_B | SEG_C | SEG_D | SEG_E | SEG_F | SEG_G
const MASK_9 = SEG_A | SEG_B | SEG_C | SEG_D | SEG_F | SEG_G

const DIGIT_MASKS: Record<string, number> = {
  "0": MASK_0, "1": MASK_1, "2": MASK_2, "3": MASK_3, "4": MASK_4,
  "5": MASK_5, "6": MASK_6, "7": MASK_7, "8": MASK_8, "9": MASK_9,
  A: SEG_A | SEG_B | SEG_C | SEG_E | SEG_F | SEG_G,
  B: SEG_F | SEG_E | SEG_D | SEG_C | SEG_G,
  C: SEG_A | SEG_F | SEG_E | SEG_D,
  D: SEG_B | SEG_C | SEG_D | SEG_E | SEG_G,
  E: SEG_A | SEG_F | SEG_E | SEG_D | SEG_G,
  F: SEG_A | SEG_F | SEG_E | SEG_G,
  x: SEG_SLASH | SEG_BACKSLASH,
  X: SEG_SLASH | SEG_BACKSLASH,
  "/": SEG_SLASH,
  "-": SEG_G,
  "—": SEG_G,
}

/** 返回某位字符应点亮的段 bitmask；分隔点、冒号与空格返回 0（由点阵单独绘制）。 */
export function sevenSegmentMask(char: string): number {
  const key = char.length === 1 ? char : ""
  if (Object.prototype.hasOwnProperty.call(DIGIT_MASKS, key)) return DIGIT_MASKS[key]
  const upper = char.toUpperCase()
  return Object.prototype.hasOwnProperty.call(DIGIT_MASKS, upper) ? DIGIT_MASKS[upper] : 0
}

export type SevenSegKind = "digit" | "dot" | "colon" | "slash" | "dash" | "space"

export function sevenSegmentKind(char: string): SevenSegKind {
  if (char === ".") return "dot"
  if (char === ":") return "colon"
  if (char === "/" || char === "\\") return "slash"
  if (char === "-" || char === "—") return "dash"
  if (!char || char === " " || sevenSegmentMask(char) === 0) return "space"
  return "digit"
}

/** 排版权重：数字位占满 1 个位宽，分隔符略窄，既像数码管又节省横向空间。 */
export function sevenSegmentWeight(char: string): number {
  switch (sevenSegmentKind(char)) {
    case "dot": return 0.50
    case "colon": return 0.56
    case "slash": return 0.62
    case "dash": return 0.72
    case "space": return 0.48
    default: return 1
  }
}

export function isClockSeparator(char: string): boolean {
  const kind = sevenSegmentKind(char)
  return kind === "dot" || kind === "colon"
}

/** 确定性伪随机整数（0..range-1）：相同 (slot, step) 必得同值，相邻格与相邻帧各自独立跳变。 */
export function scrambleValue(slot: number, step: number, range = 10): number {
  let h = (Math.imul(slot + 1, 0x9e3779b1) ^ Math.imul(step + 1, 0x85ebca6b)) >>> 0
  h ^= h >>> 16
  h = Math.imul(h, 0x7feb352d) >>> 0
  h ^= h >>> 15
  h = Math.imul(h, 0x846ca68b) >>> 0
  h ^= h >>> 16
  // 末尾 ^ 运算结果是有符号 int32，必须先 >>> 0 转回无符号再取模，避免产生负数。
  return range > 0 ? (h >>> 0) % range : 0
}

/** 跳字用的随机数字字符；每次跳变都是独立数字，不是递增/递减滚轮。 */
export function scrambleDigit(slot: number, step: number): string {
  return String(scrambleValue(slot, step, 10))
}

/**
 * 把格式化后的 IP 按显示权重折成 1~3 行：
 * 以「段 + 其后冒号」为最小断行单位（如 "2001:"、"0db8:"、"0000::"、"/64"），
 * 绝不切断一个 4 位十六进制段，也不会让冒号出现在行首。
 */
export function wrapClockLines(text: string, maxWeight = 14.6): string[] {
  const source = text || "—"
  const tokens: string[] = []
  const re = /[^:]*:+/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(source)) !== null) {
    if (m.index > last) tokens.push(source.slice(last, m.index))
    tokens.push(m[0])
    last = re.lastIndex
  }
  if (last < source.length) tokens.push(source.slice(last))
  // 仅把末尾不含冒号的尾巴（如 "/64"）并回紧邻的前一段，保持 "::/64" 不拆开；
  // 注意绝不能循环合并，否则所有以 ":" 结尾的段会被连成一整个 token。
  if (tokens.length >= 2 && !tokens[tokens.length - 1].includes(":")) {
    tokens[tokens.length - 2] += tokens[tokens.length - 1]
    tokens.pop()
  }

  const tokenWeight = (t: string) => {
    let sum = 0
    for (const ch of Array.from(t)) sum += sevenSegmentWeight(ch)
    return sum
  }
  const lines: string[] = []
  let current = ""
  let weight = 0
  for (const token of tokens) {
    const w = tokenWeight(token)
    if (current && weight + w > maxWeight) {
      lines.push(current)
      current = token
      weight = w
    } else {
      current += token
      weight += w
    }
  }
  if (current) lines.push(current)
  return lines.filter(line => line.length > 0)
}

/** 未拿到出口 IP 时的占位布局骨架（15 个字符位，分隔点位置固定）。 */
export const PROBE_SKELETON = "000.000.000.000"

export interface ClockFrame {
  /** 每个槽位当前应显示的字符。 */
  text: string
  /** 未锁定分隔点的点亮状态（跳字阶段闪烁，锁定后常亮）。 */
  separatorLit: boolean
  /** 动画是否已完全落定（落定后定时器应停止）。 */
  settled: boolean
  /** 当前已真正锁定（显示 target 原字符）的槽位数，单调不减。 */
  lockedCount: number
}

/** 出口探测阶段：骨架各位独立跳字（频率 16~28 次/秒），分隔点闪烁。 */
export function clockProbeFrame(tick: number): ClockFrame {
  const step = Number.isFinite(tick) ? Math.max(0, Math.floor(tick)) : 0
  const chars = Array.from(PROBE_SKELETON)
  let text = ""
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    if (isClockSeparator(ch)) text += ch
    else text += scrambleDigit(i, step * 3 + i * 7)
  }
  return { text, separatorLit: step % 3 !== 1, settled: false, lockedCount: 0 }
}

/**
 * 目标 IP 锁定阶段（step 为整数步，步长由组件定时器推进）：
 * - step < leadSteps：全位跳字前奏，分隔点闪烁；
 * - leadSteps <= step < leadSteps + lockSteps：从左到右依次锁定，未锁定位继续跳字；
 * - step >= leadSteps + lockSteps：返回 target 原文与 settled=true（调用方随后直接按 target 渲染）。
 * 函数是纯函数，不读隐私状态，因此切换隐私开关时可用当前 target 直接重算而不重播动画。
 */
export function clockLockFrame(target: string, step: number, leadSteps: number, lockSteps: number): ClockFrame {
  const s = Number.isFinite(step) ? Math.max(0, Math.floor(step)) : 0
  const lead = Math.max(0, Math.floor(leadSteps))
  const span = Math.max(1, Math.floor(lockSteps))
  const chars = Array.from(target)
  if (s >= lead + span) {
    return { text: target, separatorLit: true, settled: true, lockedCount: chars.length }
  }
  let text = ""
  let lockedCount = 0
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    const lockAt = lead + Math.ceil(span * (i + 1) / Math.max(1, chars.length))
    if (s >= lockAt) {
      text += ch
      lockedCount = i + 1
    } else if (sevenSegmentKind(ch) === "digit") {
      text += scrambleDigit(i + 31, s + i * 5)
    } else if (isClockSeparator(ch)) {
      text += ch
    } else {
      // x、/、- 等在锁定前先用跳变数字占位，锁定瞬间切成真实段形（如 x 交叉斜段）。
      text += scrambleDigit(i + 57, s)
    }
  }
  return { text, separatorLit: s % 3 !== 2, settled: false, lockedCount }
}
