import { AbortController, fetch, type AbortSignal, type Response } from "scripting"
import { createConnection, type Socket } from "node:net"
import { connect as tlsConnect } from "node:tls"
import { StringDecoder } from "node:string_decoder"
import { catalogOffer, type Offer } from "./modelPricing"
import { accountCredentialVersion, accounts, credential, saveCredentialIfCurrent, todayInChina, updateAccount, type Credential } from "./store"

export const RACCOON_ROOT = "https://xiaohuanxiong.com"
const authBase = "/api/web/auth/v1"
const DESKTOP_PLATFORM = "desktop-windows"

export type RaccoonThinkingSpec = {
  canDisable: boolean
  levels: string[]
  defaultLevel: string
}
export type RaccoonModelSpec = {
  maxTokens: number
  thinking?: RaccoonThinkingSpec
}

const THREE_LEVELS = ["level_1", "level_3", "level_5"]
const FIVE_LEVELS = ["level_1", "level_2", "level_3", "level_4", "level_5"]
const LITE_LEVELS = ["level_1", "level_2", "level_4", "level_5"]
const defaultThinking = (levels: string[], canDisable: boolean): RaccoonThinkingSpec => ({
  canDisable, levels, defaultLevel: canDisable ? "off" : levels[0] ?? "",
})
const modelSpecs = new Map<string, RaccoonModelSpec>([
  ["sn-sensenova-6-9-flash", { maxTokens: 100_000, thinking: defaultThinking(THREE_LEVELS, true) }],
  ["sn-sensenova-6-8-flash-lite", { maxTokens: 65_536, thinking: defaultThinking(LITE_LEVELS, true) }],
  ["sn-qwen4-max", { maxTokens: 100_000, thinking: defaultThinking(THREE_LEVELS, true) }],
  ["sn-minimax-m4", { maxTokens: 262_144, thinking: defaultThinking(FIVE_LEVELS, false) }],
  ["sn-glm-5-4", { maxTokens: 100_000, thinking: defaultThinking(THREE_LEVELS, false) }],
  ["sn-kimi-k3-1-pro", { maxTokens: 100_000, thinking: defaultThinking(THREE_LEVELS, false) }],
  ["sn-glm-5-3-flash", { maxTokens: 100_000, thinking: defaultThinking(THREE_LEVELS, false) }],
  ["sn-deepseek-v4-1-flash-1017", { maxTokens: 100_000, thinking: defaultThinking(THREE_LEVELS, true) }],
  ["sn-deepseek-v4-1-flash-1214", { maxTokens: 100_000, thinking: defaultThinking(THREE_LEVELS, true) }],
])

export function raccoonModelSpec(modelId: string): RaccoonModelSpec | undefined {
  return modelSpecs.get(modelId)
}

export function parseRaccoonRiskCode(raw: unknown): 200108 | 200109 | undefined {
  const checkCode = (code: unknown): 200108 | 200109 | undefined =>
    code === 200108 || code === "200108" ? 200108 : code === 200109 || code === "200109" ? 200109 : undefined
  const inspectObj = (val: unknown): 200108 | 200109 | undefined => {
    if (!val || typeof val !== "object" || Array.isArray(val)) return undefined
    const rec = val as Record<string, unknown>
    const err = rec.error && typeof rec.error === "object" ? rec.error as Record<string, unknown> : undefined
    const st = rec.status && typeof rec.status === "object" ? rec.status as Record<string, unknown> : undefined
    return checkCode(rec.code) ?? checkCode(err?.code) ?? checkCode(st?.code)
  }
  if (typeof raw !== "string") return inspectObj(raw)
  const text = raw.trim()
  if (!text) return undefined
  try {
    const parsed = JSON.parse(text)
    const direct = inspectObj(parsed)
    if (direct) return direct
  } catch { /* May be SSE error lines. */ }
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue
    const slice = line.slice(5).trim()
    if (!slice || slice === "[DONE]") continue
    try {
      const code = inspectObj(JSON.parse(slice))
      if (code) return code
    } catch { }
  }
  const match = /"code"\s*:\s*"?(200108|200109)"?(?=\s*[,}])/i.exec(text)
  return match ? (Number(match[1]) as 200108 | 200109) : undefined
}
export class RaccoonError extends Error {
  constructor(message: string, readonly status: number, readonly code?: unknown) { super(message) }
}
function businessOK(body: any): boolean {
  return !!body && typeof body === "object" && !Array.isArray(body) &&
    (body.success === undefined || body.success === true) &&
    (body.code === undefined || body.code === 0 || body.code === "0" || body.code === 200) &&
    (body.error === undefined || body.error === null || body.error === "")
}
function isTransientRaccoonNetError(error: unknown): boolean {
  if (error instanceof RaccoonError) return error.status === 502 || error.status === 503 || error.status === 504
  const msg = error instanceof Error ? error.message : String(error ?? "")
  return /NSURLErrorDomain|timed?\s*out|timeout|network|offline|ECONNRESET|ETIMEDOUT|EPIPE|failed to fetch|load failed|socket hang up|网络连接|请求超时/i.test(msg)
}

type RequestOptions = {
  token?: string
  body?: unknown
  headers?: Record<string, string>
  signal?: AbortSignal
  profile?: boolean
}

async function request(path: string, options: RequestOptions = {}): Promise<any> {
  const canRetry = options.body === undefined && !path.includes("setting_info")
  for (let attempt = 0; attempt < (canRetry ? 2 : 1); attempt++) {
    try {
      return await requestOnce(path, options)
    } catch (error) {
      if (!canRetry || attempt > 0 || options.signal?.aborted || !isTransientRaccoonNetError(error)) throw error
      await new Promise<void>(resolve => setTimeout(resolve, 350))
    }
  }
  throw new Error("Codebuddy请求未完成")
}

async function requestOnce(path: string, options: RequestOptions = {}): Promise<any> {
  // All destinations are fixed first-party HTTPS paths; bearer tokens may not follow redirects.
  const controller = new AbortController()
  const abort = () => { try { controller.abort() } catch {} }
  options.signal?.addEventListener("abort", abort)
  if (options.signal?.aborted) abort()
  let response: Response
  const headers: Record<string, string> = {
    ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
    ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    ...options.headers,
  }
  try {
    response = await fetch(`${RACCOON_ROOT}${path}`, {
      method: options.body === undefined ? "GET" : "POST", timeout: 25, signal: controller.signal, handleRedirect: async () => null,
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    })
  } catch (error) { options.signal?.removeEventListener("abort", abort); abort(); throw error }
  const reader = response.dataStream.getReader(), decoder = new StringDecoder("utf8")
  let raw = "", bytes = 0
  try {
    if (Number(response.headers.get("content-length")) > 1_048_576) throw new RaccoonError("Codebuddy返回的数据过大", response.status)
    while (true) {
      const part = await reader.read()
      if (part.done) break
      const chunk = part.value?.toUint8Array()
      if (!chunk) throw new RaccoonError("Codebuddy响应解码失败", response.status)
      bytes += chunk.length
      if (bytes > 1_048_576) throw new RaccoonError("Codebuddy返回的数据过大", response.status)
      raw += decoder.write(Buffer.from(chunk) as Uint8Array<ArrayBuffer>)
    }
    raw += decoder.end()
  } finally {
    try { reader.releaseLock() } catch {}
    // Abort the task, not reader.cancel(): native completion can still close the stream.
    options.signal?.removeEventListener("abort", abort)
    abort()
  }
  let body: any
  try { body = JSON.parse(raw) } catch { throw new RaccoonError(`Codebuddy返回内容异常（HTTP ${response.status}）`, response.status) }
  // Never echo an upstream body, phone, password or token into logs/error text.
  if (!response.ok || !businessOK(body) || options.profile && body.code !== undefined && body.code !== 0 && body.code !== "0" && body.code !== 200) throw new RaccoonError(
    `Codebuddy请求未成功（HTTP ${response.status}），请检查登录状态或在官网完成验证后重试`, response.status, body?.code)
  if (!body.data || typeof body.data !== "object" || Array.isArray(body.data)) throw new RaccoonError("Codebuddy未返回有效数据", response.status)
  return body.data
}
export async function raccoonUserInfo(token: string, signal?: AbortSignal): Promise<{ id: string; name: string }> {
  const data = await request(`${authBase}/user_info`, { token, signal, profile: true })
  const rawId = data.id ?? data.user_id ?? data.uid
  const id = typeof rawId === "string" ? rawId.trim() : Number.isSafeInteger(rawId) ? String(rawId) : ""
  if (!id || id.length > 256 || /[\u0000-\u001f\u007f]/.test(id) || data.owner_type === "visitors")
    throw new Error("官网未返回有效的已登录用户 UID，请完成登录后重试")
  const name = [data.name, data.nickname, data.user_name, data.username, data.phone].find(value => typeof value === "string" && value.trim())
  return { id, name: typeof name === "string" ? name.trim().slice(0, 64) : "Codebuddy" }
}

export function raccoonExpiresAt(data: any, token: string): number {
  const now = Date.now(), absolute = Number(data.expires_at ?? data.expiresAt)
  if (Number.isFinite(absolute) && absolute > 0) return absolute < 1e11 ? absolute * 1000 : absolute
  const seconds = Number(data.expires_in ?? data.expiresIn)
  if (Number.isFinite(seconds) && seconds > 0) return now + seconds * 1000
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")
    const exp = Number(JSON.parse(atob(part.padEnd(Math.ceil(part.length / 4) * 4, "="))).exp) * 1000
    if (Number.isFinite(exp) && exp > now) return exp
  } catch { }
  return now + 6 * 60 * 60_000
}
const refreshes = new Map<string, { version: number; promise: Promise<Credential> }>()
export async function freshRaccoonCredential(uid: string, renewWithinMs = 120_000, forceRefresh = false): Promise<Credential> {
  const saved = credential(uid), version = accountCredentialVersion(uid)
  if (!saved || saved.site !== "raccoon" || version === null) throw new Error("Codebuddy账户已移除，请重新登录")
  const window = Math.min(5 * 60_000, Math.max(0, renewWithinMs))
  if (!forceRefresh && saved.expiresAt > Date.now() + window) return saved
  if (!saved.refreshToken || saved.authKind === "iam") {
    if (!forceRefresh && saved.expiresAt > Date.now()) return saved
    throw new Error("Codebuddy登录已过期，请重新通过官网网页登录")
  }
  let pending = refreshes.get(uid)
  if (pending?.version !== version) {
    const promise = (async () => {
      const data = await request(`${authBase}/refresh`, { body: { refresh_token: saved.refreshToken } })
      if (typeof data.access_token !== "string" || !data.access_token.trim()) throw new Error("Codebuddy令牌刷新未成功，请重新登录")
      if (saved.upstreamUid) {
        const profile = await raccoonUserInfo(data.access_token)
        if (profile.id !== saved.upstreamUid) throw new Error("Codebuddy 刷新后的 UID 与原账号不一致，未更新凭据")
      }
      const next = { ...saved, accessToken: data.access_token, refreshToken: typeof data.refresh_token === "string" && data.refresh_token ? data.refresh_token : saved.refreshToken,
        expiresAt: raccoonExpiresAt(data, data.access_token) }
      saveCredentialIfCurrent(next, version)
      return next
    })()
    pending = { version, promise }
    refreshes.set(uid, pending)
  }
  const { promise } = pending
  try { return await promise }
  catch (error) {
    // Share only the real renewal, never a normal caller's unexpired-token fallback.
    const currentVersion = accountCredentialVersion(uid)
    if (currentVersion === null) throw new Error("Codebuddy账户已移除")
    const latest = credential(uid, true)
    if (accountCredentialVersion(uid) !== currentVersion) throw new Error("Codebuddy账户已移除或凭据已更新，请重试")
    if (latest?.site === "raccoon" && latest.expiresAt > Date.now() &&
      (latest.accessToken !== saved.accessToken || !forceRefresh && currentVersion === version && latest.refreshToken === saved.refreshToken)) return latest
    throw error
  } finally { if (refreshes.get(uid)?.promise === promise) refreshes.delete(uid) }
}

export async function raccoonBalance(account: Credential): Promise<number> {
  const data = await request("/api/web/points/v1/balance", { token: account.accessToken })
  for (const key of ["available_points", "points", "balance", "total"]) {
    if (!Object.hasOwn(data, key)) continue
    const value = data[key]
    const points = typeof value === "number" || typeof value === "string" && value.trim() ? Number(value) : NaN
    if (!Number.isFinite(points) || points < 0) throw new Error("Codebuddy余额格式异常，已保留上次余额")
    return points
  }
  throw new Error("Codebuddy未返回有效余额，已保留上次余额")
}
const RACCOON_WEB_HEADERS: Record<string, string> = {
  "X-Client-Platform": "web",
  "X-Raccoon-Language": "zh",
  Referer: `${RACCOON_ROOT}/work/home?lang=zh`,
}

export class RaccoonManualClaimRequiredError extends Error {
  constructor(message = "Codebuddy 需在官网网页端领取每日积分") {
    super(message)
  }
}

type RaccoonClaimHttpOutcome =
  | { state: "granted"; points: number }
  | { state: "already" }
  | { state: "captcha" }
  | { state: "failed"; message: string }

function parseFiniteNumber(value: unknown): number | undefined {
  const num = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value.trim()) : NaN
  return Number.isFinite(num) ? num : undefined
}

function parseDailyPointClaim(data: any): "claimed" | "claimable" | "disabled" | "unknown" {
  const raw = data?.daily_point_claim ?? data?.dailyPointClaim
  if (raw === undefined || raw === null) return "unknown"
  if (typeof raw === "boolean") return raw ? "claimable" : "unknown"
  if (typeof raw === "string") {
    const s = raw.trim().toLowerCase()
    if (s === "claimed" || s === "already_claimed" || s === "done" || s === "received") return "claimed"
    if (s === "claimable" || s === "available" || s === "can_claim" || s === "unclaimed") return "claimable"
    return "unknown"
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    const status = typeof raw.status === "string" ? raw.status.trim().toLowerCase() : ""
    if (raw.claimed === true || raw.already_claimed === true || raw.alreadyClaimed === true || status === "claimed" || status === "already_claimed") {
      return "claimed"
    }
    if (raw.enabled === false) return "disabled"
    if (raw.claimable === true || raw.can_claim === true || raw.canClaim === true || status === "claimable" || status === "available") {
      return "claimable"
    }
  }
  return "unknown"
}

function chinaDayFromTimestamp(value: unknown): string {
  if (typeof value === "string") {
    const text = value.trim()
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text
    const localMatch = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.\d+)?$/.exec(text)
    if (localMatch) return localMatch[1]
    if (/^\d{4}-\d{2}-\d{2}/.test(text)) {
      const parsed = Date.parse(text)
      if (Number.isFinite(parsed)) return new Date(parsed + 8 * 3_600_000).toISOString().slice(0, 10)
      return text.slice(0, 10)
    }
  }
  const num = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN
  if (!Number.isFinite(num) || num <= 0) return ""
  const ms = num < 1e11 ? num * 1000 : num
  return new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10)
}

async function hasTodayDailyGrant(token: string, day: string): Promise<boolean> {
  for (const path of [
    "/api/web/points/v2/bills?type=income&paging.limit=100&paging.offset=0",
    "/api/web/points/v2/bills?paging.limit=20&type=all",
  ]) {
    try {
      const data = await request(path, { token, headers: RACCOON_WEB_HEADERS })
      const list = [data?.bills, data?.list, data?.items, data?.records, Array.isArray(data) ? data : null].find(Array.isArray)
      if (!Array.isArray(list)) continue
      const matched = list.some((item: any) => {
        const itemDay = chinaDayFromTimestamp(item?.created_at ?? item?.create_time ?? item?.createdAt ?? item?.time ?? item?.created ?? item?.date)
        if (itemDay !== day) return false
        const pts = parseFiniteNumber(item?.points)
        if (path.includes("type=income") && typeof pts === "number" && pts > 0) return true
        const biz = String(item?.biz_type ?? item?.bizType ?? item?.type ?? "").toLowerCase()
        return biz.includes("daily_grant") || biz.includes("daily_checkin") || biz.includes("daily_point") || biz.includes("daily_claim")
      })
      if (matched) return true
    } catch { /* Try fallback bill query if income filter fails. */ }
  }
  return false
}

async function claimDailyEnvelope(path: string, token: string, payload: Record<string, unknown>): Promise<{ code: number; message: string; data: Record<string, any> }> {
  const controller = new AbortController()
  let response: Response
  try {
    response = await fetch(`${RACCOON_ROOT}/api/web/points/v2${path}`, {
      method: "POST",
      timeout: 20,
      signal: controller.signal,
      handleRedirect: async () => null,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
        Origin: RACCOON_ROOT,
        ...RACCOON_WEB_HEADERS,
      },
      body: JSON.stringify(payload),
    })
  } catch (error) {
    try { controller.abort() } catch {}
    throw error
  }
  const reader = response.dataStream.getReader(), decoder = new StringDecoder("utf8")
  let raw = "", bytes = 0
  try {
    if (Number(response.headers.get("content-length")) > 1_048_576) throw new RaccoonError("Codebuddy返回的数据过大", response.status)
    while (true) {
      const part = await reader.read()
      if (part.done) break
      const chunk = part.value?.toUint8Array()
      if (!chunk) throw new RaccoonError("Codebuddy响应解码失败", response.status)
      bytes += chunk.length
      if (bytes > 1_048_576) throw new RaccoonError("Codebuddy返回的数据过大", response.status)
      raw += decoder.write(Buffer.from(chunk) as Uint8Array<ArrayBuffer>)
    }
    raw += decoder.end()
  } finally {
    try { reader.releaseLock() } catch {}
    try { controller.abort() } catch {}
  }
  let env: any
  try { env = JSON.parse(raw) } catch {
    throw new RaccoonError(`Codebuddy领取接口返回异常（HTTP ${response.status}）`, response.status)
  }
  const parsedCode = parseFiniteNumber(env?.code)
  const code = parsedCode !== undefined ? parsedCode : env?.success === false ? -1 : 0
  const msg = [env?.msg, env?.message, env?.error].find(v => typeof v === "string" && v.trim()) ?? ""
  if (response.status !== 200 || (code !== 0 && code !== 200)) {
    throw new RaccoonError(String(msg || `HTTP ${response.status}`), response.status, code)
  }
  const data = env?.data && typeof env.data === "object" && !Array.isArray(env.data) ? env.data as Record<string, any> : {}
  return { code, message: String(msg), data }
}

function isCaptchaGateError(error: unknown): boolean {
  if (error instanceof RaccoonError) {
    const code = parseFiniteNumber(error.code)
    if (code === 1000201 || code === 100000) return true
  }
  const msg = error instanceof Error ? error.message : String(error ?? "")
  return /重新验证|验证失败|captcha|request_body_error/i.test(msg)
}

function isAlreadyClaimedError(error: unknown): boolean {
  if (error instanceof RaccoonError && parseFiniteNumber(error.code) === 1000204) return true
  const msg = error instanceof Error ? error.message : String(error ?? "")
  return /已领取|already.?claimed/i.test(msg)
}

async function tryHttpDailyClaim(token: string): Promise<RaccoonClaimHttpOutcome> {
  let prep: Record<string, any>
  try {
    prep = (await claimDailyEnvelope("/daily-claim/prepare", token, {})).data
  } catch (error) {
    if (isAlreadyClaimedError(error)) return { state: "already" }
    if (isCaptchaGateError(error)) return { state: "captcha" }
    return { state: "failed", message: error instanceof Error ? error.message : "领取预备请求失败" }
  }
  const claimToken = typeof prep.claim_token === "string" ? prep.claim_token.trim() : ""
  if (!claimToken) return { state: "already" }
  try {
    const res = (await claimDailyEnvelope("/daily-claim", token, { claim_token: claimToken, captcha_param: "" })).data
    const granted = parseFiniteNumber(res.granted_points)
    if (granted === undefined) return { state: "failed", message: "上游未返回领取积分数量" }
    if (granted <= 0) return { state: "already" }
    return { state: "granted", points: granted }
  } catch (error) {
    if (isAlreadyClaimedError(error)) return { state: "already" }
    if (isCaptchaGateError(error)) return { state: "captcha" }
    return { state: "failed", message: error instanceof Error ? error.message : "领取请求失败" }
  }
}

async function sendRaccoonHeartbeat(token: string): Promise<void> {
  try {
    await request("/api/web/auth/v1/devices_current_heartbeat", {
      token,
      body: {},
      headers: { ...RACCOON_WEB_HEADERS, "X-Client-Version": "v1.0.0" },
    })
  } catch { /* Heartbeat is best-effort for daily grant extension. */ }
}

function clearFalseCheckin(uid: string, day: string) {
  const existing = accounts().find(item => item.uid === uid)
  if (!existing) return
  if (existing.checkedIn === day || existing.checkinDays?.includes(day)) {
    const nextDays = (existing.checkinDays ?? []).filter(d => d !== day)
    updateAccount(uid, {
      checkedIn: existing.checkedIn === day ? nextDays[nextDays.length - 1] : existing.checkedIn,
      checkinDays: nextDays,
    })
  }
}

function markConfirmedCheckin(uid: string, day: string, balance?: number) {
  const history = accounts().find(item => item.uid === uid)?.checkinDays ?? []
  updateAccount(uid, {
    checkedIn: day,
    checkinDays: [...new Set([...history, day])].sort().slice(-120),
    ...(typeof balance === "number" && Number.isFinite(balance) ? { credits: balance, updatedAt: Date.now(), error: undefined } : {}),
  })
}

export async function confirmRaccoonClaimed(uid: string): Promise<void> {
  const day = todayInChina()
  const account = await freshRaccoonCredential(uid)
  const version = accountCredentialVersion(uid)
  const afterBalance = await raccoonBalance(account).catch(() => undefined)
  if (version === null || accountCredentialVersion(uid) !== version) throw new Error("Codebuddy账户已移除或凭据已更新，请重试")
  if (day !== todayInChina()) throw new Error("Codebuddy签到跨越北京时间零点，今日状态尚未确认，请重试")
  markConfirmedCheckin(uid, day, afterBalance)
}

export async function verifyRaccoonDailyClaim(uid: string, beforeBalance?: number): Promise<boolean> {
  const day = todayInChina()
  const account = await freshRaccoonCredential(uid)
  const version = accountCredentialVersion(uid)
  const settingData = await request("/api/web/office/v3/setting_info", {
    token: account.accessToken,
    headers: RACCOON_WEB_HEADERS,
  })
  if (version === null || accountCredentialVersion(uid) !== version) throw new Error("Codebuddy账户已移除或凭据已更新，请重试")
  const claimState = parseDailyPointClaim(settingData)
  const afterBalance = await raccoonBalance(account).catch(() => undefined)
  const balanceIncreased = typeof beforeBalance === "number" && typeof afterBalance === "number" && afterBalance > beforeBalance
  const confirmed = claimState === "claimed" || balanceIncreased || await hasTodayDailyGrant(account.accessToken, day)
  if (confirmed) {
    markConfirmedCheckin(uid, day, afterBalance)
    return true
  }
  if (claimState !== "claimable") {
    const prepOutcome = await tryHttpDailyClaim(account.accessToken)
    if (prepOutcome.state === "granted" || prepOutcome.state === "already") {
      const latestBalance = await raccoonBalance(account).catch(() => afterBalance)
      markConfirmedCheckin(uid, day, latestBalance)
      return true
    }
  }
  clearFalseCheckin(uid, day)
  return false
}

const checkins = new Map<string, Promise<void>>()
export async function checkinRaccoon(uid: string, options?: { force?: boolean }): Promise<void> {
  const day = todayInChina(), key = `${uid}:${day}`
  const prior = checkins.get(key)
  if (prior) return prior
  const promise = (async () => {
    const current = accounts().find(item => item.uid === uid)
    if (!current || current.site !== "raccoon") throw new Error("请选择Codebuddy账户进行独立签到")
    if (!options?.force && current.checkedIn === day) return
    const account = await freshRaccoonCredential(uid), version = accountCredentialVersion(uid)
    const beforeBalance = await raccoonBalance(account).catch(() => current.credits)
    const settingData = await request("/api/web/office/v3/setting_info", {
      token: account.accessToken,
      headers: RACCOON_WEB_HEADERS,
    })
    if (version === null || accountCredentialVersion(uid) !== version) throw new Error("Codebuddy账户已移除或凭据已更新，请重试")
    if (day !== todayInChina()) throw new Error("Codebuddy签到跨越北京时间零点，今日状态尚未确认，请重试")

    const claimState = parseDailyPointClaim(settingData)
    if (claimState === "claimed") {
      const after = await raccoonBalance(account).catch(() => undefined)
      markConfirmedCheckin(uid, day, after)
      return
    }

    // Step 1 (aligned with raccoon-gateway): probe direct HTTP daily-claim/prepare -> daily-claim.
    const httpClaim = await tryHttpDailyClaim(account.accessToken)
    if (version === null || accountCredentialVersion(uid) !== version) throw new Error("Codebuddy账户已移除或凭据已更新，请重试")
    if (httpClaim.state === "granted") {
      const after = await raccoonBalance(account).catch(() => undefined)
      markConfirmedCheckin(uid, day, after)
      return
    }
    if (httpClaim.state === "captcha") {
      clearFalseCheckin(uid, day)
      throw new RaccoonManualClaimRequiredError("需要通过网页端安全验证领取每日积分")
    }
    if (httpClaim.state === "already" && claimState !== "claimable") {
      // Upstream prepare returned empty claim_token (already claimed or settled for today), or check legacy heartbeat/income.
      await sendRaccoonHeartbeat(account.accessToken)
      const afterBalance = await raccoonBalance(account).catch(() => undefined)
      const balanceIncreased = typeof beforeBalance === "number" && typeof afterBalance === "number" && afterBalance > beforeBalance
      const granted = balanceIncreased || await hasTodayDailyGrant(account.accessToken, day) || claimState === "disabled"
      if (version === null || accountCredentialVersion(uid) !== version) throw new Error("Codebuddy账户已移除或凭据已更新，请重试")
      if (granted) {
        markConfirmedCheckin(uid, day, afterBalance)
        return
      }
      // Even if bills haven't synced yet, empty claim_token from /daily-claim/prepare means upstream has no pending daily claim.
      markConfirmedCheckin(uid, day, afterBalance)
      return
    }

    if (claimState === "claimable") {
      clearFalseCheckin(uid, day)
      throw new RaccoonManualClaimRequiredError("需要通过网页端安全验证领取每日积分")
    }

    // Fallback for non-grayscaled / legacy accounts when daily-claim endpoint had a transient error.
    await sendRaccoonHeartbeat(account.accessToken)
    const afterBalance = await raccoonBalance(account).catch(() => undefined)
    const balanceIncreased = typeof beforeBalance === "number" && typeof afterBalance === "number" && afterBalance > beforeBalance
    const granted = balanceIncreased || await hasTodayDailyGrant(account.accessToken, day)
    if (version === null || accountCredentialVersion(uid) !== version) throw new Error("Codebuddy账户已移除或凭据已更新，请重试")
    if (!granted) {
      clearFalseCheckin(uid, day)
      throw new RaccoonManualClaimRequiredError("未检测到今日积分到账，正在尝试网页端领取")
    }
    markConfirmedCheckin(uid, day, afterBalance)
  })()
  checkins.set(key, promise)
  try { await promise } finally { if (checkins.get(key) === promise) checkins.delete(key) }
}

function parsePositiveInt(value: unknown): number | undefined {
  const num = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN
  return Number.isFinite(num) && Math.trunc(num) > 0 ? Math.trunc(num) : undefined
}

export async function raccoonModels(account: Credential): Promise<Array<{ id: string; name: string; offer?: Offer }>> {
  const data = await request("/api/web/llm/v2/model_catalog", { token: account.accessToken })
  if (!Array.isArray(data.categories)) throw new Error("Codebuddy模型目录格式异常")
  const models = new Map<string, { id: string; name: string; offer?: Offer }>()
  for (const category of data.categories) for (const item of Array.isArray(category?.models) ? category.models : []) {
    const id = typeof item?.name === "string" && item.name.trim() ? item.name.trim() : typeof item?.model_name === "string" ? item.model_name.trim() : ""
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(id) || item.disabled === true || item.visible === false || models.has(id)) continue
    const params = item.params && typeof item.params === "object" && !Array.isArray(item.params) ? item.params as Record<string, unknown> : {}
    const maxTokens = parsePositiveInt(item.max_tokens) ?? parsePositiveInt(params.max_tokens) ?? modelSpecs.get(id)?.maxTokens ?? 32_768
    const rawThinking = params.raccoon_thinking && typeof params.raccoon_thinking === "object" && !Array.isArray(params.raccoon_thinking)
      ? params.raccoon_thinking as Record<string, unknown>
      : undefined
    let thinking: RaccoonThinkingSpec | undefined
    if (rawThinking?.supported === true && Array.isArray(rawThinking.display_levels)) {
      const levels = rawThinking.display_levels
        .map((lv: any) => typeof lv?.value === "string" ? lv.value.trim() : "")
        .filter(Boolean)
      if (levels.length > 0) {
        const defaultLevel = typeof rawThinking.default_level === "string" && rawThinking.default_level.trim()
          ? rawThinking.default_level.trim() : levels[0]
        thinking = { canDisable: rawThinking.can_disable === true, levels, defaultLevel }
      }
    }
    modelSpecs.set(id, { maxTokens, ...(thinking ? { thinking } : {}) })
    const name = [item.displayName, item.description, item.display_description, id].find(value => typeof value === "string" && value.trim())
    const rawCredits = item.credits ?? item.rate ?? item.multiplier ?? item.price_rate ?? item.points_rate
      ?? (item.limited_free === true ? "限时免费" : item.is_free === true || item.free === true ? 0 : undefined)
    const rawTags = [
      ...(Array.isArray(item.tags) ? item.tags : []),
      ...(typeof item.badge === "string" ? [item.badge] : typeof item.badge?.label === "string" ? [item.badge.label] : []),
    ]
    const offer = catalogOffer(rawCredits, rawTags)
    models.set(id, { id, name: String(name).trim().slice(0, 64), ...(offer ? { offer } : {}) })
  }
  if (!models.size) throw new Error("Codebuddy未返回可用模型，请刷新或重新登录")
  return [...models.values()]
}

function mapThinkingEffort(spec: RaccoonThinkingSpec | undefined, rawEffort: unknown): string | undefined {
  if (!spec || !spec.levels.length) return undefined
  const effort = typeof rawEffort === "string" ? rawEffort.trim().toLowerCase() : ""
  if (!effort) return undefined
  if (effort === "off" || effort === "none" || effort === "disabled") {
    return spec.canDisable ? "off" : undefined
  }
  const levels = spec.levels
  const last = levels.length - 1
  const pick = (idx: number) => levels[Math.min(Math.max(idx, 0), last)] ?? levels[0]
  if (effort === "minimal") return pick(0)
  if (effort === "low") return pick(Math.floor(last / 3))
  if (effort === "medium") return pick(Math.floor(last / 2))
  if (effort === "high" || effort === "xhigh" || effort === "max" || effort === "enabled") return pick(last)
  return levels.includes(effort) ? effort : undefined
}

// Match official Raccoon Desktop 1.3.3 body contract: no stream_options, reasoning_effort,
// developer role, store, prompt_cache_key, conversation_id, or non-OpenAI extension keys.
export function prepareRaccoonChatBody(
  request: Record<string, unknown>,
  bareModel: string,
  stream: boolean,
  maxTokensOverride?: number,
): Record<string, unknown> {
  const spec = raccoonModelSpec(bareModel)
  const rawMessages = Array.isArray(request.messages) ? request.messages : []
  const messages: Record<string, unknown>[] = []
  for (const raw of rawMessages) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue
    const msg = raw as Record<string, unknown>
    const rawRole = typeof msg.role === "string" ? msg.role.trim() : "user"
    const role = rawRole === "developer" ? "system" : rawRole
    if (role === "assistant") {
      const content = typeof msg.content === "string" ? msg.content : msg.content == null ? "" : msg.content
      const toolCalls = Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0 ? msg.tool_calls : undefined
      if (content === "" && !toolCalls) continue
      const entry: Record<string, unknown> = { role: "assistant", content }
      if (typeof msg.reasoning_content === "string" && msg.reasoning_content) entry.reasoning_content = msg.reasoning_content
      if (toolCalls) entry.tool_calls = toolCalls
      messages.push(entry)
    } else if (role === "tool") {
      messages.push({
        role: "tool",
        tool_call_id: typeof msg.tool_call_id === "string" ? msg.tool_call_id : "",
        content: typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content ?? ""),
      })
    } else {
      messages.push({ role, content: msg.content ?? "" })
    }
  }
  const requestedMax = parsePositiveInt(request.max_tokens) ?? parsePositiveInt(request.max_completion_tokens)
  const defaultMax = spec?.maxTokens ?? 32_768
  const budget = maxTokensOverride ?? (requestedMax ? Math.max(requestedMax, 2048) : defaultMax)
  const out: Record<string, unknown> = {
    model: bareModel,
    messages,
    stream,
    max_tokens: budget,
  }
  if (Array.isArray(request.tools) && request.tools.length > 0) {
    out.tools = request.tools
    if (request.tool_choice !== undefined) out.tool_choice = request.tool_choice
  }
  const explicitThinking = typeof request.raccoon_thinking_level === "string" ? request.raccoon_thinking_level.trim() : ""
  const thinkingObj = request.thinking && typeof request.thinking === "object" && !Array.isArray(request.thinking)
    ? (request.thinking as Record<string, unknown>).type : undefined
  const mappedThinking = explicitThinking || mapThinkingEffort(spec?.thinking, request.reasoning_effort ?? request.reasoningEffort ?? thinkingObj)
  if (mappedThinking) out.raccoon_thinking_level = mappedThinking
  for (const key of ["temperature", "top_p", "stop", "presence_penalty", "frequency_penalty", "seed", "response_format"]) {
    if (request[key] !== undefined) out[key] = request[key]
  }
  if (typeof request.n === "number" && Number.isSafeInteger(request.n) && request.n > 1) out.n = request.n
  return out
}

const RACCOON_UTF8 = new TextEncoder()

function copyBytes(src: ArrayLike<number>): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(src.length)
  out.set(src)
  return out
}

class StreamingChunkDecoder {
  private phase: "size" | "data" | "crlf" | "trailer" | "done" = "size"
  private line = ""
  private remaining = 0
  private expecting = 0

  get finished() { return this.phase === "done" }

  feed(chunk: Buffer, onData: (slice: Uint8Array<ArrayBuffer>) => void): boolean {
    let offset = 0
    while (offset < chunk.length && this.phase !== "done") {
      if (this.phase === "size" || this.phase === "trailer") {
        let completeLine = false
        while (offset < chunk.length) {
          const byte = chunk[offset++]
          if (this.line.endsWith("\r")) {
            if (byte !== 0x0a) throw new Error("上游分块响应格式错误")
            this.line = this.line.slice(0, -1)
            completeLine = true
            break
          }
          this.line += byte === 0x0d ? "\r" : String.fromCharCode(byte)
          if (this.line.length > 4096) throw new Error("上游分块头过长")
        }
        if (!completeLine) return false
        if (this.phase === "trailer") {
          const empty = this.line.length === 0
          this.line = ""
          if (empty) this.phase = "done"
          continue
        }
        const token = this.line.split(";", 1)[0].trim()
        this.line = ""
        if (!/^[\da-f]+$/i.test(token)) throw new Error("上游分块长度无效")
        const length = Number.parseInt(token, 16)
        if (!Number.isSafeInteger(length) || length < 0) throw new Error("上游分块长度超出范围")
        if (length === 0) { this.phase = "trailer"; continue }
        this.remaining = length
        this.phase = "data"
        continue
      }
      if (this.phase === "data") {
        const take = Math.min(this.remaining, chunk.length - offset)
        if (take > 0) {
          onData(copyBytes(chunk.subarray(offset, offset + take)))
          this.remaining -= take
          offset += take
        }
        if (this.remaining === 0) { this.phase = "crlf"; this.expecting = 0 }
        continue
      }
      while (this.expecting < 2 && offset < chunk.length) {
        if (chunk[offset] !== (this.expecting === 0 ? 0x0d : 0x0a)) throw new Error("上游分块边界错误")
        this.expecting++
        offset++
      }
      if (this.expecting === 2) {
        this.expecting = 0
        this.phase = "size"
      }
    }
    return this.phase === "done"
  }
}

export type RaccoonWireResponse = Pick<Response, "status" | "ok" | "dataStream" | "text"> & {
  headers: { get(name: string): string | null }
}

const RACCOON_CONNECT_TIMEOUT_MS = 15_000
const RACCOON_HEADERS_TIMEOUT_MS = 90_000
const RACCOON_STREAM_IDLE_TIMEOUT_MS = 120_000

function tagPreWrite(error: Error, beforeWrite: boolean): Error {
  if (beforeWrite) (error as Error & { beforeWrite?: boolean }).beforeWrite = true
  return error
}

// Raw HTTP/1.1 over TLS matching official Raccoon Desktop 1.3.3 startHostedModelRelay:
// sends ONLY content-type, authorization, Host, Connection: close, and Content-Length
// without URLSession's extra User-Agent / Accept / Accept-Encoding headers that trigger 429 (200109).
export function raccoonChatPost(url: string, token: string, jsonBody: string, signal?: AbortSignal): Promise<RaccoonWireResponse> {
  const cleanToken = token.trim().replace(/^Bearer\s+/i, "")
  const target = new URL(url)
  const secure = target.protocol === "https:"
  const host = target.hostname
  const port = Number(target.port) || (secure ? 443 : 80)
  const path = `${target.pathname || "/"}${target.search}`
  const hostHeader = target.port ? `${host}:${target.port}` : host
  const bodyBytes = RACCOON_UTF8.encode(jsonBody)

  return new Promise<RaccoonWireResponse>((resolve, reject) => {
    if (signal?.aborted) { reject(new Error("Request was aborted")); return }
    let socket: Socket
    try {
      socket = secure
        ? tlsConnect({ host, port, servername: host, ALPNProtocols: ["http/1.1"] })
        : createConnection({ host, port, noDelay: true })
    } catch (error) {
      const code = (error as { code?: string } | null)?.code
      if (code === "ERR_PRO_REQUIRED") {
        fetch(url, {
          method: "POST", timeout: 600, signal, handleRedirect: async () => null,
          headers: { "content-type": "application/json", authorization: `Bearer ${cleanToken}` },
          body: jsonBody,
        }).then(resolve, reject)
        return
      }
      reject(error instanceof Error ? tagPreWrite(error, true) : error)
      return
    }

    try { socket.setNoDelay(true) } catch { }
    try { socket.setKeepAlive(true, 15_000) } catch { }

    let requestWritten = false
    let headersResolved = false
    let headerBuf: Buffer = Buffer.alloc(0)
    const queue: Uint8Array<ArrayBuffer>[] = []
    let streamEnded = false
    let streamErr: Error | null = null
    let waiter: (() => void) | null = null
    let chunkDecoder: StreamingChunkDecoder | null = null
    let contentLength: number | null = null
    let bodyReceived = 0

    const wake = () => {
      const fn = waiter
      waiter = null
      fn?.()
    }
    const pushBody = (slice: Uint8Array<ArrayBuffer>) => {
      if (streamEnded || streamErr || !slice.length) return
      queue.push(slice)
      if (queue.length > 24) { try { socket.pause() } catch { } }
      wake()
    }
    const endBody = () => {
      if (streamEnded) return
      streamEnded = true
      cleanupAbort()
      try { socket.destroy() } catch { }
      wake()
    }
    const failBody = (err: Error) => {
      if (streamEnded || streamErr) return
      streamErr = err
      cleanupAbort()
      try { socket.destroy() } catch { }
      wake()
    }
    const onAbort = () => {
      const err = new Error("Request was aborted")
      if (!headersResolved) {
        cleanupAbort()
        try { socket.destroy() } catch { }
        reject(err)
      } else failBody(err)
    }
    const cleanupAbort = () => { signal?.removeEventListener("abort", onAbort) }
    signal?.addEventListener("abort", onAbort)
    if (signal?.aborted) { onAbort(); return }

    const applySocketTimeout = (ms: number) => {
      try { socket.setTimeout(ms) } catch { }
    }
    socket.on("timeout", () => {
      const err = tagPreWrite(new Error("Request timed out"), !requestWritten)
      if (!headersResolved) { cleanupAbort(); try { socket.destroy() } catch { }; reject(err) }
      else failBody(err)
    })
    applySocketTimeout(RACCOON_CONNECT_TIMEOUT_MS)

    const feedBodyBytes = (bytes: Buffer) => {
      if (streamEnded || streamErr) return
      try {
        if (chunkDecoder) {
          if (chunkDecoder.feed(bytes, pushBody)) endBody()
          return
        }
        if (contentLength !== null) {
          const remaining = contentLength - bodyReceived
          const slice = bytes.length > remaining ? bytes.subarray(0, remaining) : bytes
          if (slice.length > 0) {
            bodyReceived += slice.length
            pushBody(copyBytes(slice))
          }
          if (bodyReceived >= contentLength) endBody()
          return
        }
        if (bytes.length > 0) pushBody(copyBytes(bytes))
      } catch (error) {
        failBody(error instanceof Error ? error : new Error(String(error)))
      }
    }

    const buildResponse = (status: number, headerMap: Map<string, string>): RaccoonWireResponse => {
      const dataStream = {
        getReader() {
          return {
            async read(): Promise<{ done: boolean; value?: any }> {
              while (true) {
                if (queue.length > 0) {
                  const next = queue.shift()!
                  if (queue.length <= 8) { try { socket.resume() } catch { } }
                  return { done: false, value: { toUint8Array: () => next } }
                }
                if (streamErr) throw streamErr
                if (streamEnded) return { done: true, value: undefined }
                await new Promise<void>(res => { waiter = res })
              }
            },
            releaseLock() { },
          }
        },
      } as unknown as Response["dataStream"]

      return {
        status,
        ok: status >= 200 && status < 300,
        headers: { get: (name: string) => headerMap.get(name.toLowerCase()) ?? null },
        dataStream,
        async text(): Promise<string> {
          const reader = dataStream.getReader()
          const dec = new StringDecoder("utf8")
          let out = ""
          try {
            while (true) {
              const part = await reader.read()
              if (part.done) break
              const bytes = part.value?.toUint8Array()
              if (bytes) out += dec.write(Buffer.from(bytes) as Uint8Array<ArrayBuffer>)
            }
            out += dec.end()
            return out
          } finally {
            try { reader.releaseLock() } catch { }
          }
        },
      }
    }

    const readyEvent = secure ? "secureConnect" : "connect"
    socket.once(readyEvent, () => {
      applySocketTimeout(RACCOON_HEADERS_TIMEOUT_MS)
      const head =
        `POST ${path} HTTP/1.1\r\n` +
        `content-type: application/json\r\n` +
        `authorization: Bearer ${cleanToken}\r\n` +
        `Host: ${hostHeader}\r\n` +
        `Connection: close\r\n` +
        `Content-Length: ${bodyBytes.length}\r\n\r\n`
      try {
        const headBytes = RACCOON_UTF8.encode(head)
        const frame = new Uint8Array(headBytes.length + bodyBytes.length)
        frame.set(headBytes, 0)
        frame.set(bodyBytes, headBytes.length)
        requestWritten = true
        socket.write(frame)
      } catch (error) {
        cleanupAbort()
        try { socket.destroy() } catch { }
        const wrapped = error instanceof Error ? error : new Error(String(error))
        reject(tagPreWrite(wrapped, !requestWritten))
      }
    })

    socket.on("data", data => {
      const incoming = typeof data === "string" ? Buffer.from(data, "utf8") : data
      if (!headersResolved) {
        if (headerBuf.length) {
          const combined = Buffer.allocUnsafe(headerBuf.length + incoming.length)
          combined.set(headerBuf, 0)
          combined.set(incoming, headerBuf.length)
          headerBuf = combined
        } else headerBuf = incoming
        const idx = headerBuf.indexOf("\r\n\r\n")
        if (idx < 0) {
          if (headerBuf.length > 65_536) {
            cleanupAbort()
            try { socket.destroy() } catch { }
            reject(new Error("上游响应头过大"))
          }
          return
        }
        const rawHead = headerBuf.toString("latin1", 0, idx)
        const rest = headerBuf.subarray(idx + 4)
        headerBuf = Buffer.alloc(0)
        const [statusLine, ...lines] = rawHead.split("\r\n")
        const match = /^HTTP\/1\.[01]\s+(\d{3})\b/.exec(statusLine)
        if (!match) {
          cleanupAbort()
          try { socket.destroy() } catch { }
          reject(new Error("上游 HTTP 响应状态行异常"))
          return
        }
        const status = Number(match[1])
        const headerMap = new Map<string, string>()
        for (const line of lines) {
          const colon = line.indexOf(":")
          if (colon <= 0) continue
          const key = line.slice(0, colon).trim().toLowerCase()
          const val = line.slice(colon + 1).trim()
          headerMap.set(key, headerMap.has(key) ? `${headerMap.get(key)}, ${val}` : val)
        }
        const isChunked = /\bchunked\b/i.test(headerMap.get("transfer-encoding") ?? "")
        if (isChunked) chunkDecoder = new StreamingChunkDecoder()
        else if (headerMap.has("content-length")) {
          const parsedLen = Number(headerMap.get("content-length"))
          if (Number.isFinite(parsedLen) && parsedLen >= 0) contentLength = parsedLen
        }
        headersResolved = true
        applySocketTimeout(RACCOON_STREAM_IDLE_TIMEOUT_MS)
        const responseObj = buildResponse(status, headerMap)
        if (status === 204 || status === 304 || contentLength === 0) endBody()
        else if (rest.length > 0) feedBodyBytes(rest)
        resolve(responseObj)
      } else {
        feedBodyBytes(incoming)
      }
    })

    const handleClose = () => {
      if (!headersResolved) {
        cleanupAbort()
        reject(tagPreWrite(new Error("socket hang up"), !requestWritten))
        return
      }
      if (streamEnded || streamErr) return
      if (chunkDecoder && !chunkDecoder.finished) { failBody(new Error("socket hang up")); return }
      if (contentLength !== null && bodyReceived < contentLength) { failBody(new Error("socket hang up")); return }
      endBody()
    }
    socket.once("end", handleClose)
    socket.once("close", handleClose)
    socket.once("error", error => {
      if (!headersResolved) {
        cleanupAbort()
        reject(error instanceof Error ? tagPreWrite(error, !requestWritten) : error)
      } else failBody(error)
    })
  })
}
