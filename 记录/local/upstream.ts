import { fetch } from "scripting"
import { catalogOffer, catalogPromotions, type Offer } from "./modelPricing"
import { freshRaccoonCredential, raccoonBalance, raccoonModels, RACCOON_ROOT } from "./raccoon"
import { accountCredentialVersion, accounts, credential, modelCatalog, normalizeAvatarUrl, saveCredential, saveCredentialIfCurrent, saveModelCatalog, todayInChina, updateAccount, type Account, type Credential, type ModelEntry, type ModelRealm, type Site } from "./store"

// Keep site and client versions together: the upstream's login and chat code changes these independently.
const SITES: Record<Site, { api: string; origin: string }> = {
  cn: { api: "https://copilot.tencent.com", origin: "https://www.codebuddy.cn" },
  intl: { api: "https://www.codebuddy.ai", origin: "https://www.codebuddy.ai" },
  workbuddy: { api: "https://www.workbuddy.ai", origin: "https://www.workbuddy.ai" },
  raccoon: { api: RACCOON_ROOT, origin: RACCOON_ROOT },
}
const LOGIN_VERSION = "2.176.0"
const LOGIN_UA = `CLI/${LOGIN_VERSION} CodeBuddy/${LOGIN_VERSION}`
const CHAT_CN = "https://www.workbuddy.cn"
const BILLING_CN = "https://www.workbuddy.cn"
const CLI_VERSION = "2.165.0"
const CHAT_UA: Record<Site, string> = {
  cn: `WorkBuddy/5.9.3 WorkBuddy/5.9.3 CLI/${CLI_VERSION}`,
  intl: `WorkBuddy/5.8.4 workbuddy-ai/5.8.4 CLI/${CLI_VERSION}`,
  workbuddy: `WorkBuddy/5.8.4 workbuddy-ai/5.8.4 CLI/${CLI_VERSION}`,
  raccoon: "",
}

export type LoginSession = { site: Site; state: string; url: string; startedAt: number; accountVersions?: Record<string, number> }
export type CheckinCalendarData = { heatmap: Array<{ date: string; score: number | null }>; incomplete?: boolean }

export class UpstreamError extends Error {
  constructor(message: string, readonly status: number, readonly code?: number) { super(message) }
}

function isTransientNetworkError(error: unknown): boolean {
  if (error instanceof TypeError) return true
  const msg = error instanceof Error ? error.message : String(error ?? "")
  return /NSURLErrorDomain|timed?\s*out|timeout|network|offline|ECONNRESET|ETIMEDOUT|EPIPE|failed to fetch|load failed|socket hang up|cancel(?:l)?ed|网络连接|请求超时/i.test(msg)
}

function loginPending(error: unknown): boolean {
  return error instanceof UpstreamError
    ? error.code === 11217 || error.code === 12151 || error.status === 429 || error.status >= 500
    : isTransientNetworkError(error)
}

async function envelope(url: string, options: { method?: string; headers?: Record<string, string>; body?: unknown; timeout?: number } = {}): Promise<any> {
  const method = options.method ?? "GET"
  const canRetry = method === "GET" && options.body === undefined
  for (let attempt = 0; attempt < (canRetry ? 2 : 1); attempt++) {
    try {
      const response = await fetch(url, {
        method, timeout: options.timeout ?? 30,
        headers: { Accept: "application/json", "Content-Type": "application/json", ...options.headers },
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      })
      if (canRetry && attempt === 0 && (response.status === 502 || response.status === 503 || response.status === 504)) {
        try { await response.text() } catch {}
        await new Promise<void>(resolve => setTimeout(resolve, 350))
        continue
      }
      const raw = await response.text()
      let payload: any
      try { payload = JSON.parse(raw) } catch { throw new UpstreamError(response.status === 401 ? "登录态已过期或失效（HTTP 401）" : `上游返回了无法解析的内容（HTTP ${response.status}）`, response.status) }
      if (!response.ok || payload?.code !== 0) {
        throw new UpstreamError(String(payload?.msg ?? payload?.message ?? `上游 HTTP ${response.status}`).slice(0, 180), response.status, Number(payload?.code))
      }
      return payload.data
    } catch (error) {
      if (canRetry && attempt === 0 && isTransientNetworkError(error)) {
        await new Promise<void>(resolve => setTimeout(resolve, 350))
        continue
      }
      throw error
    }
  }
  throw new Error("请求未完成")
}

function loginHeaders(site: Site): Record<string, string> {
  const origin = SITES[site].origin
  return { Origin: origin, Referer: `${origin}/`, "X-Requested-With": "XMLHttpRequest", "User-Agent": LOGIN_UA }
}

type AvatarProfile = { uid?: unknown; enterpriseId?: unknown; avatarUrl?: unknown; avatar_url?: unknown }

const avatarOf = (profile: AvatarProfile | null | undefined) =>
  normalizeAvatarUrl(profile?.avatarUrl) ?? normalizeAvatarUrl(profile?.avatar_url)

export async function beginLogin(site: Site): Promise<LoginSession> {
  if (site === "raccoon") throw new Error("请使用独立的Codebuddy官网网页登录入口")
  const accountVersions = Object.fromEntries(accounts().map(item => [item.uid, accountCredentialVersion(item.uid)!]))
  const data = await envelope(`${SITES[site].api}/v2/plugin/auth/state?platform=CLI`, { method: "POST", body: {}, headers: loginHeaders(site) })
  if (typeof data?.state !== "string" || typeof data?.authUrl !== "string") throw new Error("上游未返回授权链接")
  const url = new URL(data.authUrl)
  if (url.protocol !== "https:") throw new Error("授权链接不是 HTTPS")
  if (!url.searchParams.has("version")) url.searchParams.set("version", LOGIN_VERSION)
  return { site, state: data.state, url: url.toString(), startedAt: Date.now(), accountVersions }
}

export async function pollLogin(session: LoginSession, expectedUid?: string): Promise<Credential | null> {
  if (session.site === "raccoon") throw new Error("Codebuddy不使用 Safari 授权轮询")
  if (Date.now() - session.startedAt > 15 * 60_000) throw new Error("授权已过期，请重新发起")
  const version = expectedUid ? accountCredentialVersion(expectedUid) : null
  if (expectedUid && version === null) throw new Error("账号已移除，请重新添加")
  const base = SITES[session.site].api
  let token: any
  try { token = await envelope(`${base}/v2/plugin/auth/token?state=${encodeURIComponent(session.state)}`, { headers: loginHeaders(session.site) }) }
  catch (error) {
    if (loginPending(error)) return null
    throw error
  }
  const accessToken = token?.accessToken ?? token?.access_token
  if (!accessToken) return null
  if (typeof accessToken !== "string" || !accessToken.trim()) throw new Error("上游返回的登录凭据格式异常")
  let info: any
  try { info = await envelope(`${base}/v2/plugin/login/account?state=${encodeURIComponent(session.state)}`, { headers: { ...loginHeaders(session.site), Authorization: `Bearer ${accessToken}` } }) }
  catch (error) {
    if (loginPending(error)) return null
    throw error
  }
  if (!/^[\w-]{1,64}$/.test(info?.uid ?? "")) throw new Error("上游返回的 UID 无效")
  if (expectedUid && info.uid !== expectedUid) throw new Error(`授权账号 UID 不匹配：${info.uid}`)
  const value: Credential = {
    uid: info.uid, nickname: String(info.nickname || info.uid), site: session.site, avatarUrl: avatarOf(info),
    domain: String(token.domain || ""), enterpriseId: String(info.enterpriseId || ""),
    accessToken, refreshToken: String(token.refreshToken ?? token.refresh_token ?? ""),
    expiresAt: tokenExpiry(token, accessToken),
  }
  if (expectedUid) {
    const latestVersion = accountCredentialVersion(expectedUid)
    if (latestVersion === null) throw new Error("账号已移除，请重新添加")
    saveCredentialIfCurrent(value, latestVersion)
  } else {
    if (session.accountVersions && Object.hasOwn(session.accountVersions, value.uid) && accountCredentialVersion(value.uid) === null) {
      throw new Error("原账号在授权期间已被移除，请重新发起授权")
    }
    saveCredential(value)
  }
  return value
}

const refreshing = new Map<string, { version: number; promise: Promise<Credential> }>()
function randomHex(bytes = 16): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), byte => byte.toString(16).padStart(2, "0")).join("")
}

export function timeOrderedId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  let time = Date.now()
  for (let index = 5; index >= 0; index--) {
    bytes[index] = time % 256
    time = Math.floor(time / 256)
  }
  bytes[6] = bytes[6] & 0x0f | 0x70
  bytes[8] = bytes[8] & 0x3f | 0x80
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function hostFrom(value: string): string {
  try { return new URL(value).hostname } catch { return value.replace(/^https?:\/\//, "").split(/[/:]/)[0] }
}

function jwtPayload(token: string): Record<string, unknown> {
  try {
    const part = token.split(".")[1]
    if (!part) return {}
    const padded = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=")
    return JSON.parse(atob(padded))
  } catch { return {} }
}

// The gateway answers either an absolute expiresAt (seconds or milliseconds) or a relative expiresIn.
// A rotated token whose expiry is not read would be refreshed again on every request.
function absoluteExpiry(value: unknown): number {
  const number = typeof value === "number" ? value
    : typeof value === "string" && value.trim() ? Number(value.trim()) : NaN
  if (!Number.isFinite(number) || number <= 0) return 0
  return number < 1e11 ? number * 1000 : number
}

function tokenExpiry(data: any, accessToken: string, fallback = 0): number {
  const absolute = absoluteExpiry(data?.expiresAt ?? data?.expires_at)
  if (absolute) return absolute
  const seconds = Number(data?.expiresIn ?? data?.expires_in)
  if (Number.isFinite(seconds) && seconds > 0) return Date.now() + seconds * 1000
  const jwt = Number(jwtPayload(accessToken).exp) * 1000
  if (Number.isFinite(jwt) && jwt > Date.now()) return jwt
  if (Number.isFinite(fallback) && fallback > Date.now() + 30 * 60_000) return fallback
  return Date.now() + 60 * 60_000
}

// Renewal is single-use upstream: refresh with the latest stored token, and after a failure
// take a newer token another instance may have just saved instead of spending the old one again.
export async function freshCredential(uid: string, renewWithinMs = 5 * 60_000, forceRefresh = false): Promise<Credential> {
  const version = accountCredentialVersion(uid)
  const saved = version === null ? null : credential(uid)
  if (!saved || version === null) throw new Error("账号凭据不存在，请重新登录")
  if (saved.site === "raccoon") return freshRaccoonCredential(uid, renewWithinMs, forceRefresh)
  if (!forceRefresh && saved.expiresAt > Date.now() + renewWithinMs) return saved
  if (!saved.refreshToken) throw new Error("导入的 Access Token 已过期或即将过期，请重新授权或导入含刷新令牌的凭据")
  const inFlight = refreshing.get(uid)
  if (inFlight?.version === version) return inFlight.promise
  const promise = (async () => {
    const currentVersion = accountCredentialVersion(uid)
    const current = currentVersion === null ? null : credential(uid)
    if (!current || currentVersion === null) throw new Error("账号凭据不存在，请重新登录")
    if (!forceRefresh && current.expiresAt > Date.now() + renewWithinMs) return current
    if (!current.refreshToken) throw new Error("导入的 Access Token 已过期或即将过期，请重新授权或导入含刷新令牌的凭据")
    const request = async (value: Credential) => {
      const base = SITES[value.site].api
      const domain = value.domain || hostFrom(base)
      const data = await envelope(`${base}/v2/plugin/auth/token/refresh`, {
        method: "POST", body: {}, headers: {
          Accept: "application/json, text/plain, */*", Authorization: `Bearer ${value.accessToken}`,
          "X-Requested-With": "XMLHttpRequest", "X-Request-ID": randomHex(),
          "X-Refresh-Token": value.refreshToken, "X-User-Id": uid, "X-Domain": domain,
          "X-Product": "SaaS", "User-Agent": CHAT_UA[value.site],
          "X-Auth-Refresh-Source": "plugin", ...(value.enterpriseId ? { "X-Enterprise-Id": value.enterpriseId } : {}),
        },
      })
      const accessToken = data?.accessToken ?? data?.access_token
      if (typeof accessToken !== "string" || !accessToken.trim()) throw new Error("刷新登录态失败，请重新授权")
      return { ...value, accessToken, refreshToken: data.refreshToken ?? data.refresh_token ?? value.refreshToken,
        domain: data.domain || value.domain, expiresAt: tokenExpiry(data, accessToken, value.expiresAt) }
    }
    let next: Credential
    try { next = await request(current) }
    catch (error) {
      // WorkBuddy spends a refresh token once; another script instance may have won this renewal.
      await new Promise<void>(resolve => setTimeout(resolve, 300))
      const latestVersion = accountCredentialVersion(uid)
      const latest = latestVersion === null ? null : credential(uid, true)
      if (!latest) throw new Error("账号已移除或凭据已更新，请重新发起授权")
      const usable = (item: Credential) => item.expiresAt > Date.now() && (!forceRefresh || item.accessToken !== current.accessToken)
      // A replacement can be used only from storage; never retry an old snapshot after reauthorization.
      if (latestVersion !== currentVersion) {
        if (usable(latest)) return latest
        throw error
      }
      if (!forceRefresh && latest.expiresAt > Date.now() + renewWithinMs) return latest
      if (forceRefresh && latest.accessToken !== current.accessToken && latest.expiresAt > Date.now()) return latest
      if (!latest.refreshToken || latest.refreshToken === current.refreshToken) {
        // An early renewal must not break an unchanged, still-usable sign-in,
        // but a forceRefresh after HTTP 401 must never hand back the exact rejected token.
        if (usable(latest)) return latest
        throw error
      }
      try { next = await request(latest) }
      catch {
        const stored = accountCredentialVersion(uid) === null ? null : credential(uid, true)
        if (stored && usable(stored)) return stored
        throw error
      }
    }
    try { saveCredentialIfCurrent({ ...next, avatarUrl: undefined }, currentVersion) }
    catch (error) {
      const latest = accountCredentialVersion(uid) === null ? null : credential(uid, true)
      if (latest && latest.expiresAt > Date.now()) return latest
      throw error
    }
    // Keep avatar metadata from the account list when rotating a token.
    return next
  })()
  refreshing.set(uid, { version, promise })
  try { return await promise } finally { if (refreshing.get(uid)?.promise === promise) refreshing.delete(uid) }
}

const avatarRefreshes = new Map<string, { version: number; promise: Promise<void> }>()

export async function refreshAccountAvatar(uid: string): Promise<void> {
  if (accounts().find(item => item.uid === uid)?.site === "raccoon") return
  const account = await freshCredential(uid)
  const version = accountCredentialVersion(uid)
  if (version === null || credential(uid)?.accessToken !== account.accessToken) return
  const existing = avatarRefreshes.get(uid)
  if (existing?.version === version) return existing.promise

  const base = SITES[account.site].api
  const options = { timeout: 5, headers: { ...loginHeaders(account.site), Authorization: `Bearer ${account.accessToken}`,
    "X-Domain": account.domain || hostFrom(base), "Cache-Control": "no-cache" } }
  const matches = (profile: AvatarProfile | null | undefined) => profile?.uid === uid &&
    String(profile.enterpriseId ?? "") === account.enterpriseId
  const request = async (path: string) => {
    try { return await envelope(`${base}/v2/plugin/${path}`, options) }
    catch { return undefined }
  }
  const promise = (async () => {
    // The official client also gets avatars from the account list when the current profile omits them.
    const profile: AvatarProfile | undefined = await request("account")
    let avatarUrl = matches(profile) ? avatarOf(profile) : undefined
    if (!avatarUrl) {
      const list = await request("accounts")
      const profiles = Array.isArray(list?.accounts) ? list.accounts.filter(matches) : []
      if (profiles.length === 1) avatarUrl = avatarOf(profiles[0])
    }
    if (!avatarUrl || accountCredentialVersion(uid) !== version) return
    updateAccount(uid, { avatarUrl, avatarCheckedAt: Date.now() })
  })()
  avatarRefreshes.set(uid, { version, promise })
  try { await promise }
  finally { if (avatarRefreshes.get(uid)?.promise === promise) avatarRefreshes.delete(uid) }
}

function parseImportedCredential(raw: string, site: Site): Credential {
  if (site === "raccoon") throw new Error("Codebuddy请使用独立官网网页登录，不能导入 WorkBuddy 凭据")
  let source: any
  try { source = JSON.parse(raw) } catch { throw new Error("所选钥匙串内容不是有效的凭据 JSON") }
  if (!source || typeof source !== "object" || Array.isArray(source)) throw new Error("所选钥匙串内容不是账号凭据")
  if (source.provider && source.provider !== "workBuddy") throw new Error("所选记录不是 WorkBuddy 凭据")
  const auth = source.auth && typeof source.auth === "object" ? source.auth : source
  const account = source.account && typeof source.account === "object" ? source.account : source
  const metadata = source.metadata && typeof source.metadata === "object" ? source.metadata : {}
  const knownUids = [account.uid, auth.uid, metadata.uid, source.uid].filter(value => value != null).map(value => String(value).trim())
  const accountUid = knownUids[0]
  if (!accountUid) throw new Error("所选凭据没有 UID")
  if (!/^[\w-]{1,64}$/.test(accountUid)) throw new Error("账号 UID 无效")
  for (const knownUid of knownUids) {
    if (knownUid !== accountUid) throw new Error("填写的 UID 与所选凭据不一致")
  }
  const accessToken = String(auth.accessToken ?? auth.access_token ?? "").trim()
  if (!accessToken) throw new Error("所选记录没有 Access Token")
  const refreshToken = String(auth.refreshToken ?? auth.refresh_token ?? "").trim()
  const domain = String(auth.domain ?? metadata.domain ?? "").trim()
  const realm = site === "cn" ? "cn" : "global"
  if ([metadata.region, source.region, auth.realm].some(value => value != null && String(value).trim() && String(value).trim() !== realm))
    throw new Error("选择的站点与凭据区域不一致")
  if (source.site && source.site !== site) throw new Error("选择的站点与凭据站点不一致")
  const host = hostFrom(domain).toLowerCase()
  const validHost = site === "cn" ? /^(?:[\w-]+\.)*(?:codebuddy\.cn|workbuddy\.cn|copilot\.tencent\.com)$/ :
    site === "intl" ? /^(?:[\w-]+\.)*codebuddy\.ai$/ : /^(?:[\w-]+\.)*workbuddy\.ai$/
  if (domain && !validHost.test(host)) throw new Error("选择的站点与凭据域名不一致")
  const rawExpiry = auth.expiresAt ?? auth.expires_at
  const parsedExpiry = rawExpiry == null ? 0 : typeof rawExpiry === "string" && !/^\d+$/.test(rawExpiry) ? Date.parse(rawExpiry) : Number(rawExpiry)
  if (rawExpiry != null && (!Number.isFinite(parsedExpiry) || parsedExpiry <= 0)) throw new Error("所选凭据的过期时间无效")
  const absoluteExpiry = parsedExpiry > 0 ? (parsedExpiry < 1e11 ? parsedExpiry * 1000 : parsedExpiry) : 0
  const tokenExpiry = Number(jwtPayload(accessToken).exp) * 1000
  const expiresIn = Number(auth.expiresIn ?? auth.expires_in)
  const knownExpiry = [absoluteExpiry, Number.isFinite(tokenExpiry) ? tokenExpiry : 0].filter(value => value > 0)
  const expiry = (knownExpiry.length ? Math.min(...knownExpiry) : 0)
    || (Number.isFinite(expiresIn) && expiresIn > 0 ? Date.now() + expiresIn * 1000 : Date.now() + 60 * 60_000)
  if (expiry <= Date.now() && !refreshToken) throw new Error("所选凭据已过期，请重新授权")
  const value: Credential = {
    uid: accountUid, nickname: String(account.nickname ?? metadata.nickname ?? accountUid).trim() || accountUid,
    avatarUrl: avatarOf(account) ?? avatarOf(metadata), site, domain: domain || (site === "cn" ? "www.workbuddy.cn" : site === "intl" ? "www.codebuddy.ai" : "www.workbuddy.ai"),
    enterpriseId: String(account.enterpriseId ?? account.enterprise_id ?? metadata.enterpriseId ?? ""),
    accessToken, refreshToken, expiresAt: expiry,
  }
  return value
}

export function parseKeychainWorkBuddy(raw: string, fallbackSite: Site): Credential | null {
  let source: any
  try { source = JSON.parse(raw) } catch { return null }
  if (!source || typeof source !== "object" || Array.isArray(source) || source.provider && source.provider !== "workBuddy") return null
  const auth = source.auth && typeof source.auth === "object" ? source.auth : source
  const account = source.account && typeof source.account === "object" ? source.account : source
  const metadata = source.metadata && typeof source.metadata === "object" ? source.metadata : {}
  const domain = hostFrom(String(auth.domain ?? metadata.domain ?? "")).toLowerCase()
  const domainSite: Site | null = /(^|\.)codebuddy\.ai$/.test(domain) ? "intl" : /(^|\.)workbuddy\.ai$/.test(domain) ? "workbuddy"
    : /(^|\.)(?:codebuddy\.cn|workbuddy\.cn|copilot\.tencent\.com)$/.test(domain) ? "cn" : null
  const site: Site | null = source.site === "cn" || source.site === "intl" || source.site === "workbuddy" ? source.site : null
  const token = auth.accessToken ?? auth.access_token
  if (!(source.provider === "workBuddy" || domainSite) || !(account.uid ?? auth.uid ?? metadata.uid ?? source.uid) || typeof token !== "string" || token.trim().length < 16) return null
  const region = metadata.region ?? source.region ?? auth.realm
  const inferred = site ?? domainSite ?? (region === "cn" ? "cn" : region === "global" && fallbackSite === "cn" ? "intl" : fallbackSite)
  return parseImportedCredential(raw, inferred)
}

function chatBase(account: Credential): string {
  if (account.site === "raccoon") return `${RACCOON_ROOT}/api/web/llm`
  if (account.site === "cn") return CHAT_CN
  if (account.domain.endsWith(".codebuddy.ai") || account.domain === "codebuddy.ai") return SITES.intl.api
  if (account.domain.endsWith(".workbuddy.ai") || account.domain === "workbuddy.ai") return SITES.workbuddy.api
  return SITES[account.site].api
}

function billingBase(account: Credential): string { return account.site === "cn" ? BILLING_CN : chatBase(account) }

function billingHeaders(account: Credential): Record<string, string> {
  return {
    Authorization: `Bearer ${account.accessToken}`, "X-Request-ID": randomHex(),
    "X-User-Id": account.uid, "X-Domain": account.domain || hostFrom(billingBase(account)),
    "User-Agent": "axios/1.16.1",
    ...(account.enterpriseId ? { "X-Enterprise-Id": account.enterpriseId, "X-Tenant-Id": account.enterpriseId } : {}),
  }
}

async function accountJSON(account: Credential, path: string, body?: unknown): Promise<any> {
  const run = (cred: Credential) => {
    const base = body === undefined ? chatBase(cred) : billingBase(cred)
    return envelope(`${base}${path}`, { method: body === undefined ? "GET" : "POST", body, headers: billingHeaders(cred) })
  }
  try {
    return await run(account)
  } catch (error) {
    if (error instanceof UpstreamError && error.status === 401 && account.site !== "raccoon" && account.refreshToken) {
      const refreshed = await freshCredential(account.uid, 5 * 60_000, true)
      return await run(refreshed)
    }
    throw error
  }
}

function billingNumber(value: unknown): number | undefined {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return undefined
  const number = Number(value)
  return Number.isFinite(number) ? number : undefined
}

function capacity(precise: unknown, plain?: unknown): number | undefined {
  const value = billingNumber(precise) ?? billingNumber(plain)
  return value === undefined ? undefined : Math.max(0, value)
}

function verifyAccountVersion(uid: string, version: number | null) {
  if (version === null || accountCredentialVersion(uid) !== version) throw new Error("账号已移除或凭据已更新，请重试")
}

export async function refreshBalance(uid: string): Promise<Account> {
  const account = await freshCredential(uid)
  const version = accountCredentialVersion(uid)
  try {
    let remain = 0, total = 0, totalKnown = true
    if (account.site === "raccoon") {
      remain = await raccoonBalance(account)
      totalKnown = false
    } else if (account.enterpriseId) {
      const data = await accountJSON(account, "/v2/billing/meter/get-enterprise-user-usage", {})
      const limit = billingNumber(data?.limitNum) ?? billingNumber(data?.limit_num)
      const used = billingNumber(data?.credit) ?? billingNumber(data?.used_num)
      if (limit === undefined || used === undefined) throw new Error("企业额度格式异常")
      total = limit < 0 ? -1 : limit
      remain = limit < 0 ? -1 : Math.max(0, limit - used)
    } else if (account.site !== "cn") {
      const data = await accountJSON(account, "/billing/meter/get-user-resource-summary", {})
      if (!Array.isArray(data?.Packages)) throw new Error("国际版额度格式异常")
      for (const item of data.Packages) {
        const size = capacity(item?.CycleTotalCapacity) ?? 0
        const left = capacity(item?.CycleRemainCapacity)
        if (left === undefined) throw new Error("国际版账单缺少有效剩余额度")
        if (!size && left) totalKnown = false
        total += size
        remain += size ? Math.min(size, left) : left
      }
    } else {
      const now = new Date()
      const body = {
        PageNumber: 1, PageSize: 100, ProductCode: "p_tcaca", Status: [0, 3],
        PackageEndTimeRangeBegin: now.toISOString().slice(0, 19).replace("T", " "),
        PackageEndTimeRangeEnd: new Date(now.getTime() + 100 * 365 * 86400000).toISOString().slice(0, 19).replace("T", " "),
      }
      const data = await accountJSON(account, "/v2/billing/meter/get-user-resource", body)
      if (!Array.isArray(data?.Response?.Data?.Accounts)) throw new Error("国内版额度格式异常")
      for (const item of data.Response.Data.Accounts) {
        const cycleSize = capacity(item?.CycleCapacitySizePrecise, item?.CycleCapacitySize) ?? 0
        const cycle = cycleSize > 0
        const size = cycle ? cycleSize : capacity(item?.CapacitySizePrecise, item?.CapacitySize) ?? 0
        const reported = cycle ? capacity(item.CycleCapacityRemainPrecise, item.CycleCapacityRemain)
          : capacity(item?.CapacityRemainPrecise, item?.CapacityRemain)
        const used = cycle ? capacity(item.CycleCapacityUsedPrecise, item.CycleCapacityUsed)
          : capacity(item?.CapacityUsedPrecise, item?.CapacityUsed)
        const leftFromUsed = size > 0 && used != null ? size - used : Infinity
        if (reported === undefined && !Number.isFinite(leftFromUsed)) throw new Error("国内版账单缺少有效剩余额度")
        const left = Math.max(0, Math.min(
          reported ?? leftFromUsed,
          leftFromUsed,
          size || Infinity,
        ))
        if (!size && left) totalKnown = false
        total += size
        remain += left
      }
    }
    if (!Number.isFinite(remain) || !Number.isFinite(total)) throw new Error("账单额度超出有效范围")
    verifyAccountVersion(uid, version)
    updateAccount(uid, { credits: remain, total: totalKnown ? total : undefined, updatedAt: Date.now(), error: undefined })
  } catch (error) {
    if (version !== null && accountCredentialVersion(uid) === version) updateAccount(uid, { error: text(error) })
    throw error
  }
  return accounts().find(item => item.uid === uid)!
}

export async function checkin(uid: string): Promise<void> {
  if (accounts().find(item => item.uid === uid)?.site === "raccoon") throw new Error("Codebuddy请使用独立签到入口")
  const account = await freshCredential(uid)
  if (account.site !== "cn" || account.enterpriseId) throw new Error("该账号不支持国内版个人签到")
  const version = accountCredentialVersion(uid)
  const requestDay = todayInChina()
  try { await accountJSON(account, "/v2/billing/meter/daily-checkin", {}) }
  catch (error) {
    if (!(error instanceof UpstreamError && /已签到|already/i.test(error.message))) throw error
  }
  verifyAccountVersion(uid, version)
  if (requestDay === todayInChina()) {
    updateAccount(uid, { checkedIn: requestDay })
    return
  }
  // Recheck the new day only if the POST straddled Beijing midnight.
  const day = todayInChina()
  let confirmed = false
  try {
    const data = await accountJSON(account, "/v2/billing/meter/checkin-activity-status", {})
    confirmed = data?.today_checked_in === true && day === todayInChina()
  } catch { }
  if (!confirmed) throw new Error("签到请求跨越了北京时间零点，今日状态尚未确认，请重试。")
  verifyAccountVersion(uid, version)
  updateAccount(uid, { checkedIn: day })
}

export async function fetchCheckinCalendar(uid: string): Promise<CheckinCalendarData> {
  const account = await freshCredential(uid)
  if (account.site !== "cn" || account.enterpriseId) throw new Error("该账号不支持国内版个人签到")
  const version = accountCredentialVersion(uid)
  const data = await accountJSON(account, "/activity/growth/heatmap")
  verifyAccountVersion(uid, version)
  const cells = Array.isArray(data) ? data : [data?.cells, data?.days, data?.heatmap].find(Array.isArray)
  if (!cells) throw new Error("上游未返回签到日历数据")
  const scores = new Map<string, number | null>()
  let incomplete = false
  for (const raw of cells) {
    const date = typeof raw?.date === "string" ? raw.date : typeof raw?.day === "string" ? raw.day : ""
    const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : null
    if (!parsedDate || !Number.isFinite(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date) {
      incomplete = true
      continue
    }
    const value = raw?.score
    const number = typeof value === "number" || (typeof value === "string" && value.trim()) ? Number(value) : NaN
    const score = Number.isFinite(number) && number >= 0 ? number : null
    if (score === null) incomplete = true
    if (scores.has(date) && scores.get(date) !== score) {
      scores.set(date, null)
      incomplete = true
    } else if (!scores.has(date)) scores.set(date, score)
  }
  return { heatmap: Array.from(scores, ([date, score]) => ({ date, score })), incomplete }

}

const text = (error: unknown) => error instanceof Error ? error.message : String(error)

// 与上游 nonChatModel 判据保持一致：嵌入/补全前缀、极小输出、媒体生成模型不可用于对话。
const ROUTER_MODEL_IDS = new Set(["auto", "fast-model", "balanced-model"])
function nonChatModel(id: string, maxOutputTokens: number, tags: string[]): boolean {
  const lower = id.toLowerCase()
  if (ROUTER_MODEL_IDS.has(lower)) return true
  if (["nes-", "completion-", "codewise-"].some(prefix => lower.startsWith(prefix))) return true
  if (maxOutputTokens > 0 && maxOutputTokens <= 256) return true
  return tags.some(tag => ["text-to-image", "image-to-image", "text-to-video", "image-to-video"].includes(tag.toLowerCase().trim()))
}

function fetchCatalog(account: Credential, path: string): Promise<any> {
  return envelope(`${chatBase(account)}${path}`, {
    headers: { ...billingHeaders(account), "User-Agent": CHAT_UA[account.site], "X-Product": "SaaS", Accept: "application/json, text/plain, */*" },
  })
}

type FetchedModel = { id: string; name: string; offer?: Offer }

// 目录 = /v3/config（全量及促销活动）与 /console 企业端点（cli agent 过滤）的并集；两路并发、各自容错。
export async function fetchModels(uid: string): Promise<FetchedModel[]> {
  if (accounts().find(item => item.uid === uid)?.site === "raccoon") return raccoonModels(await freshCredential(uid))
  let account: Credential
  try { account = await freshCredential(uid) }
  catch (error) { throw new Error(`获取模型列表失败：${text(error)}`) }
  const entries = new Map<string, FetchedModel>()
  let promos: ReturnType<typeof catalogPromotions> | undefined
  const collect = (raw: any) => {
    for (const item of Array.isArray(raw) ? raw : []) {
      if (typeof item?.id !== "string" || !item.id || item.disabled === true) continue
      const tags = Array.isArray(item.tags) ? item.tags.map(String) : []
      if (nonChatModel(item.id, Number(item.maxOutputTokens) || 0, tags)) continue
      const offer = catalogOffer(item.credits, item.tags, promos?.get(item.id))
      const existing = entries.get(item.id)
      if (!existing) {
        entries.set(item.id, { id: item.id, name: String(item.name || item.id), ...(offer ? { offer } : {}) })
      } else if (!existing.offer && offer) {
        existing.offer = offer
      } else if (existing.offer && existing.offer.base === undefined && offer?.base !== undefined) {
        existing.offer = { ...existing.offer, base: offer.base }
      }
    }
  }
  const errors: string[] = []
  const [config, consoleModels] = await Promise.allSettled([
    fetchCatalog(account, "/v3/config"),
    fetchCatalog(account, "/console/enterprises/personal/models"),
  ])
  if (config.status === "fulfilled") {
    promos = catalogPromotions(config.value?.modelPromotions)
    collect(config.value?.models)
  } else errors.push(text(config.reason))
  if (consoleModels.status === "fulfilled") {
    const data = consoleModels.value
    const cli = data?.agents?.find((agent: any) => agent?.name === "cli")?.models
    if (Array.isArray(cli)) {
      const byId = new Map((Array.isArray(data.models) ? data.models : []).map((item: any) => [item?.id, item]))
      for (const id of cli) collect([byId.get(id)])
    } else collect(data?.models)
  } else errors.push(text(consoleModels.reason))
  if (!entries.size) throw new Error(errors[0] ? `获取模型列表失败：${errors[0]}` : "上游未返回可用模型")
  if (errors.length) {
    const realm: ModelRealm = account.site === "cn" ? "cn" : "global"
    for (const item of modelCatalog()) {
      if (item.realm === realm && item.uids.includes(uid) && !entries.has(item.id)) {
        const cachedOffer = item.offers?.[uid]
        entries.set(item.id, { id: item.id, name: item.name, ...(cachedOffer ? { offer: cachedOffer } : {}) })
      }
    }
  }
  return [...entries.values()]
}

export async function refreshAccountModels(uid: string): Promise<ModelEntry[]> {
  const snapshot = accounts()
  const account = snapshot.find(item => item.uid === uid)
  if (!account) return modelCatalog()
  const realm: ModelRealm = account.site === "raccoon" ? "raccoon" : account.site === "cn" ? "cn" : "global"
  const fetched = await fetchModels(uid)
  const merged = new Map<string, ModelEntry>()
  for (const item of modelCatalog()) {
    const keepUids = item.realm === realm ? item.uids.filter(id => id !== uid) : [...item.uids]
    if (keepUids.length) {
      let nextOffers: Record<string, Offer> | undefined
      if (item.offers) {
        const remaining = Object.fromEntries(Object.entries(item.offers).filter(([k]) => keepUids.includes(k)))
        if (Object.keys(remaining).length) nextOffers = remaining
      }
      merged.set(`${item.realm}:${item.id}`, {
        id: item.id, name: item.name, realm: item.realm, uids: keepUids,
        ...(nextOffers ? { offers: nextOffers } : {}),
      })
    }
  }
  for (const { id, name, offer } of fetched) {
    const key = `${realm}:${id}`
    const existing = merged.get(key)
    if (existing) {
      if (!existing.uids.includes(uid)) existing.uids.push(uid)
      if (offer) existing.offers = { ...existing.offers, [uid]: offer }
    } else {
      merged.set(key, { id, name, realm, uids: [uid], ...(offer ? { offers: { [uid]: offer } } : {}) })
    }
  }
  const list = [...merged.values()]
  if (list.length) saveModelCatalog(list, snapshot)
  return list
}

export async function refreshModelCatalog(): Promise<ModelEntry[]> {
  const merged = new Map<string, ModelEntry>()
  const snapshot = accounts()
  const previous = modelCatalog()
  const results = await Promise.all(snapshot.map(async account => {
    const realm: ModelRealm = account.site === "raccoon" ? "raccoon" : account.site === "cn" ? "cn" : "global"
    try {
      return { account, realm, entries: await fetchModels(account.uid), error: null as string | null }
    } catch (cause) {
      const fallback: FetchedModel[] = previous
        .filter(item => item.realm === realm && item.uids.includes(account.uid))
        .map(item => ({ id: item.id, name: item.name, ...(item.offers?.[account.uid] ? { offer: item.offers[account.uid] } : {}) }))
      return { account, realm, entries: fallback, error: text(cause) }
    }
  }))
  const errors: string[] = []
  let refreshed = 0
  for (const { account, realm, entries, error } of results) {
    if (error === null) refreshed++
    else errors.push(`${account.nickname}：${error}`)
    for (const { id, name, offer } of entries) {
      const key = `${realm}:${id}`
      const existing = merged.get(key)
      if (existing) {
        existing.uids.push(account.uid)
        if (offer) existing.offers = { ...existing.offers, [account.uid]: offer }
      } else {
        merged.set(key, { id, name, realm, uids: [account.uid], ...(offer ? { offers: { [account.uid]: offer } } : {}) })
      }
    }
  }
  if (!refreshed) throw new Error(errors[0] || "没有可用账号，请先登录")
  const list = [...merged.values()]
  saveModelCatalog(list, errors.length ? [] : snapshot)
  return list
}

export function accountBase(account: Credential): string {
  return chatBase(account)
}

const identityCache = new Map<string, Record<string, string>>()
const IDENTITY_CACHE_LIMIT = 32
function identityHeaders(account: Credential): Record<string, string> {
  const cacheKey = `${account.accessToken}\u0000${account.uid}\u0000${account.enterpriseId}`
  const cached = identityCache.get(cacheKey)
  if (cached) return cached
  const claims = jwtPayload(account.accessToken)
  const idSource = typeof claims.id_source === "string" ? claims.id_source : ""
  const tokenSource = typeof claims.token_source === "string" ? claims.token_source : ""
  const headers: Record<string, string> = {}
  if (idSource) headers["X-Id-Source"] = idSource
  if (account.enterpriseId || idSource) {
    if (account.enterpriseId && tokenSource) headers["X-Auth-Method"] = tokenSource
    const payload: Record<string, string> = { uin: account.uid }
    if (account.enterpriseId) payload.owner_uin = account.enterpriseId
    if (idSource) payload.id_source = idSource
    if (account.enterpriseId && tokenSource) payload.token_source = tokenSource
    headers["X-Userinfo"] = btoa(JSON.stringify(payload))
  }
  if (identityCache.size >= IDENTITY_CACHE_LIMIT) identityCache.clear()
  identityCache.set(cacheKey, headers)
  return headers
}

export function chatHeaders(account: Credential, conversationId: string, agentType: "main" | "auxiliary" = "main"): Record<string, string> {
  if (account.site === "raccoon") return { "content-type": "application/json", authorization: `Bearer ${account.accessToken}` }
  const version = account.site === "cn" ? "5.9.3" : "5.8.4"
  const brand = account.site === "cn" ? "WorkBuddy" : "workbuddy-ai"
  const messageId = timeOrderedId().replace(/-/g, "")
  const requestId = timeOrderedId().replace(/-/g, "")
  const trace = randomHex()
  const span = randomHex(8)
  const parent = randomHex(8)
  const domain = account.site === "cn" ? hostFrom(CHAT_CN) : "www.workbuddy.ai"
  return {
    "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${account.accessToken}`,
    "X-CodeBuddy-Request": "1", "X-Requested-With": "XMLHttpRequest", "X-User-Id": account.uid,
    "X-Private-Data": account.enterpriseId ? "true" : "false", "X-Product": "SaaS", "X-Agent-Purpose": "conversation",
    "X-IDE-Name": "WorkBuddy", "X-IDE-Type": "WorkBuddy", "X-IDE-Version": version,
    "User-Agent": `WorkBuddy/${version} ${brand}/${version} CLI/${CLI_VERSION}`,
    "X-Conversation-ID": conversationId, "X-Conversation-Request-ID": requestId,
    "X-Conversation-Message-ID": messageId, "X-Request-ID": messageId, "X-Root-Request-ID": requestId,
    "X-Trace-ID": trace, "X-B3-TraceId": trace, "X-B3-SpanId": span, "X-B3-ParentSpanId": parent,
    "X-B3-Sampled": "1", b3: `${trace}-${span}-1-${parent}`, traceparent: `00-${trace}-${span}-01`,
    "X-Agent-Type": agentType, "X-Agent-Intent": "craft", "X-Stainless-Lang": "js",
    "X-Stainless-Package-Version": "6.25.0", "X-Stainless-OS": "Windows", "X-Stainless-Arch": "x64",
    "X-Stainless-Runtime": "node", "X-Stainless-Runtime-Version": "v22.21.1", "X-Stainless-Retry-Count": "0",
    "X-Agent-Runtime": "local-agent", "acp-connection-id": timeOrderedId(),
    baggage: `buddyId=,buddyName=,codebuddy.session_id=${conversationId},codebuddy.conversation_request_id=${requestId},x-agent-runtime=local-agent,x-agent-intent=craft`,
    "X-Domain": domain,
    ...identityHeaders(account),
    ...(account.enterpriseId ? { "X-Enterprise-Id": account.enterpriseId } : {}),
  }
}
