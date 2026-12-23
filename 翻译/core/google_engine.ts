import { fetch, type AbortSignal } from "scripting"

/**
 * 谷歌免费网页翻译：
 * - Chrome 词典端点 clients5.google.com/translate_a/t?client=dict-chrome-ex 优先；
 * - 词典端点被限流时短时冷却（60s）并直连 translate.googleapis.com/translate_a/single?client=gtx，
 *   避免长文本后续分片每片都白等一次 dict 失败；
 * - 连续失败进入 2 分钟冷却，冷却期内由调用方直接走系统引擎。
 */

const GOOGLE_TIMEOUT_MS = 2000
const GOOGLE_COOLDOWN_MS = 2 * 60 * 1000
const DICT_COOLDOWN_MS = 60 * 1000
let googleBlockedUntil = 0
let dictLimitedUntil = 0

/** 谷歌单次请求的分片长度（URL 查询参数承载，兼顾 CJK 百分比编码膨胀）。 */
export const GOOGLE_CHUNK_LENGTH = 1000

function mapGoogleLanguage(code: string | undefined): string {
  if (!code || code === "auto") return "auto"
  if (code === "zh-Hans" || code === "zh-CN" || code === "zh") return "zh-CN"
  if (code === "zh-Hant" || code === "zh-TW" || code === "zh-HK") return "zh-TW"
  return code
}

/** 两个端点的响应结构一致：`["译文"]` 或 `[[["译文","原文",...],...],...]`。 */
function parseGooglePayload(data: unknown): string {
  if (Array.isArray(data) && typeof data[0] === "string") return data[0]
  const segs: unknown[] = Array.isArray(data) && Array.isArray((data as unknown[])[0])
    ? (data as unknown[])[0] as unknown[]
    : []
  let out = ""
  for (const seg of segs) {
    if (Array.isArray(seg) && typeof seg[0] === "string") out += seg[0]
  }
  return out
}

async function googleFetch(url: string, ms: number, signal?: AbortSignal): Promise<string> {
  const response = await fetch(url, {
    timeout: Math.ceil(ms / 1000),
    signal,
    // 被限流时 Google 302 到 www.google.com/sorry：取消跟随重定向，省一次完整下载。
    handleRedirect: async () => null,
  })
  if (!response.ok) throw new Error("Google 翻译 HTTP " + response.status)
  const data: unknown = await response.json()
  const value = parseGooglePayload(data).trim()
  if (!value) throw new Error("Google 翻译没有返回可用译文。")
  return value
}

/** 单段翻译：词典端点优先（未限流时），失败再走 gtx。失败时抛错，由调用方回退系统引擎。 */
export async function translateGoogleChunk(
  text: string,
  sourceLanguageCode: string | undefined,
  targetLanguageCode: string,
  signal?: AbortSignal,
): Promise<string> {
  const sourceText = String(text || "").trim()
  if (!sourceText) return ""
  const sl = mapGoogleLanguage(sourceLanguageCode)
  const tl = mapGoogleLanguage(targetLanguageCode)
  const q = encodeURIComponent(sourceText)
  const gtxUrl = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${sl}&tl=${tl}&dt=t&q=${q}`
  // 若词典端点近期刚被限流，直接走 gtx，省去后续分片每次重复撞墙。
  if (Date.now() < dictLimitedUntil) {
    return googleFetch(gtxUrl, GOOGLE_TIMEOUT_MS, signal)
  }
  const dictUrl = `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=${sl}&tl=${tl}&q=${q}`
  try {
    return await googleFetch(dictUrl, GOOGLE_TIMEOUT_MS, signal)
  } catch (error) {
    if (signal?.aborted) throw error
    const message = error instanceof Error ? error.message : String(error)
    const endpointLimited = message.indexOf("HTTP") >= 0
      || message.indexOf("可用译文") >= 0
    if (!endpointLimited) throw error
    const fallback = await googleFetch(gtxUrl, GOOGLE_TIMEOUT_MS, signal)
    dictLimitedUntil = Date.now() + DICT_COOLDOWN_MS
    return fallback
  }
}

/** 冷却期内跳过谷歌直连，直接走系统引擎（避免每次白等超时）。 */
export function isGoogleEngineAvailable(): boolean {
  return Date.now() >= googleBlockedUntil
}

export function markGoogleEngineBlocked() {
  googleBlockedUntil = Date.now() + GOOGLE_COOLDOWN_MS
}
