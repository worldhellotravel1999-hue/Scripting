import { AbortController, type AbortSignal } from "scripting"
import { accountCredentialGeneration, accountCredentialVersion, accounts, captureCredentialGenerations, credential, saveCredential, saveCredentialIfCurrent, type Credential } from "./store"
import { RACCOON_ROOT, RaccoonError, raccoonBalance, raccoonUserInfo, verifyRaccoonDailyClaim } from "./raccoon"

// Confirmed from the public official login SSR. /login/16 forces a /work redirect.
export const RACCOON_WEB_LOGIN_URL = `${RACCOON_ROOT}/login?lang=zh&redirect_url=%2Faccount`
export const READ_RACCOON_WEB_SESSION = `
const host = (location.hostname || "").toLowerCase();
if (location.protocol !== "https:" || (host !== "xiaohuanxiong.com" && host !== "www.xiaohuanxiong.com")) return null;
const readStore = (store, key) => { try { return store ? store.getItem(key) : null; } catch { return null; } };
const readCookie = key => {
  try {
    const parts = (document.cookie || "").split(/;\\s*/);
    for (const part of parts) {
      const idx = part.indexOf("=");
      if (idx > 0 && part.slice(0, idx) === key) return decodeURIComponent(part.slice(idx + 1));
    }
  } catch {}
  return null;
};
const read = key => readStore(localStorage, key) || readStore(sessionStorage, key) || readCookie(key);
return { origin: location.origin, iam: read("xhx_token"), legacy: read("raccoon_token"), refresh: read("raccoon_refresh_token") };
`
type WebCookie = { name: string; value: string; domain: string; path: string }
type PageSession = { origin: string; iam: string | null; legacy: string | null; refresh: string | null }
export type RaccoonWebSession = { accessToken: string; refreshToken: string; authKind: "iam" | "legacy" }

class WebLoginFailure extends Error {}

function isRaccoonHost(hostname: string): boolean {
  const host = hostname.replace(/^\./, "").toLowerCase()
  return host === "xiaohuanxiong.com" || host === "www.xiaohuanxiong.com"
}

function isAllowedLoginHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  return host === "xiaohuanxiong.com" || host.endsWith(".xiaohuanxiong.com")
    || host === "sensetime.com" || host.endsWith(".sensetime.com")
    || host === "sensecore.cn" || host.endsWith(".sensecore.cn")
    || host === "sensenova.cn" || host.endsWith(".sensenova.cn")
    || host === "qq.com" || host.endsWith(".qq.com")
    || host === "wechat.com" || host.endsWith(".wechat.com")
    || host === "tencent.com" || host.endsWith(".tencent.com")
    || host === "qcloud.com" || host.endsWith(".qcloud.com")
    || host === "myqcloud.com" || host.endsWith(".myqcloud.com")
    || host === "tencentcloud.com" || host.endsWith(".tencentcloud.com")
    || host === "geetest.com" || host.endsWith(".geetest.com")
    || host === "github.com" || host.endsWith(".github.com")
    || host === "accounts.google.com"
}

function tokenPayload(token: string): Record<string, unknown> | null {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")
    const payload = JSON.parse(atob(part.padEnd(Math.ceil(part.length / 4) * 4, "=")))
    return payload && typeof payload === "object" && !Array.isArray(payload) ? payload : null
  } catch { return null }
}

function normalizeToken(value: unknown): string | null {
  if (typeof value !== "string") return null
  let text = value.trim()
  if (!text) return null
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    try {
      const parsed = JSON.parse(text)
      if (typeof parsed === "string") text = parsed.trim()
    } catch {
      text = text.slice(1, -1).trim()
    }
  }
  if (/^Bearer\s+/i.test(text)) text = text.replace(/^Bearer\s+/i, "").trim()
  return /^[\x21-\x7e]{1,16384}$/.test(text) ? text : null
}

function isUsableToken(token: string): boolean {
  const claims = tokenPayload(token)
  // JWT decoding is only a guest/expiry prefilter, never authentication proof.
  if (claims?.owner_type === "visitors") return false
  if (typeof claims?.exp === "number" && claims.exp * 1000 <= Date.now()) return false
  return true
}

export function selectRaccoonWebSession(cookies: WebCookie[], page: PageSession | null): RaccoonWebSession | null {
  if (page) {
    try {
      const parsed = new URL(page.origin)
      if (parsed.protocol !== "https:" || !isRaccoonHost(parsed.hostname)) return null
    } catch { return null }
  }
  const readCookieValues = (name: string, preferredRaw?: string | null, requireUsable = true): string[] => {
    const matches = cookies.filter(item => item.name === name && isRaccoonHost(item.domain))
    const normalized = matches
      .map(item => normalizeToken(item.value))
      .filter((v): v is string => v !== null && (!requireUsable || isUsableToken(v)))
    const unique = [...new Set(normalized)]
    if (unique.length > 1) {
      const preferred = normalizeToken(preferredRaw)
      if (preferred && unique.includes(preferred)) return [preferred]
      // Prefer exact host cookie or latest non-visitor cookie during login transitions.
      const exact = matches.find(item => item.domain.toLowerCase() === "xiaohuanxiong.com" || item.domain.toLowerCase() === "www.xiaohuanxiong.com")
      const exactVal = exact ? normalizeToken(exact.value) : null
      if (exactVal && unique.includes(exactVal)) return [exactVal]
      return [unique[unique.length - 1]]
    }
    return unique
  }
  const iamCookies = readCookieValues("xhx_token", page?.iam, true)
  const oldCookies = readCookieValues("raccoon_token", page?.legacy, true)
  const refreshCookies = readCookieValues("raccoon_refresh_token", page?.refresh, false)

  // Evaluate candidates in priority order so an empty/visitor/expired IAM value never blocks fallback.
  const candidates: Array<{ raw: string | null | undefined; authKind: "iam" | "legacy" }> = [
    { raw: iamCookies[0], authKind: "iam" },
    { raw: page?.iam, authKind: "iam" },
    { raw: oldCookies[0], authKind: "legacy" },
    { raw: page?.legacy, authKind: "legacy" },
  ]
  for (const candidate of candidates) {
    const accessToken = normalizeToken(candidate.raw)
    if (!accessToken || !isUsableToken(accessToken)) continue
    const refreshToken = candidate.authKind === "legacy"
      ? (refreshCookies[0] ?? normalizeToken(page?.refresh) ?? "")
      : ""
    return { accessToken, authKind: candidate.authKind, refreshToken }
  }
  return null
}

export async function raccoonWebUid(upstreamUid: string): Promise<string> {
  if (/^[A-Za-z0-9_-]{1,56}$/.test(upstreamUid)) return `raccoon_${upstreamUid}`
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`raccoon-user-id-v1:${upstreamUid}`)))
  return `raccoon_${Array.from(digest.slice(0, 20), byte => byte.toString(16).padStart(2, "0")).join("")}`
}

function webExpiresAt(token: string): number {
  const exp = tokenPayload(token)?.exp
  // An opaque token has unknown lifetime. Do not invent a six-hour IAM lifetime.
  return typeof exp === "number" && Number.isFinite(exp * 1000) && exp > 0 ? exp * 1000 : Number.MAX_SAFE_INTEGER
}

let activeWebLogin = false

/** Official page owns inputs, verification and agreement. Only verified UID/tokens enter Keychain. */
export async function signInRaccoonOnWeb(expectedUid?: string, signal?: AbortSignal): Promise<Credential | null> {
  if (signal?.aborted) return null
  if (activeWebLogin) throw new WebLoginFailure("Codebuddy网页登录正在进行，请先完成或关闭当前页面")
  const expected = expectedUid ? credential(expectedUid) : null
  if (expectedUid && (!expected || expected.site !== "raccoon" || accountCredentialVersion(expectedUid) === null))
    throw new WebLoginFailure("所选Codebuddy账户已移除，请重新添加")
  const generations = captureCredentialGenerations()
  const versions = new Map(accounts().map(item => [item.uid, accountCredentialVersion(item.uid)]))
  let web: WebViewController
  try { web = new WebViewController({ ephemeral: true }) }
  catch { throw new WebLoginFailure("网页登录窗口不可用，请更新 Scripting 后重试") }
  const validation = new AbortController()
  activeWebLogin = true
  let interval: ReturnType<typeof setInterval> | null = null, deadline: ReturnType<typeof setTimeout> | null = null
  let ended = false, checking = false, lastAttempt = 0, lastToken = "", lastProblem = "", loadFailed = false
  let inFlightProbe: Promise<void> | null = null
  let activeProbeToken = 0
  let resolveResult!: (value: Credential | null) => void, rejectResult!: (error: Error) => void
  const result = new Promise<Credential | null>((resolve, reject) => { resolveResult = resolve; rejectResult = reject })
  const stop = (value: Credential | null, error?: Error) => {
    if (ended) return
    ended = true
    if (interval !== null) clearInterval(interval)
    if (deadline !== null) clearTimeout(deadline)
    validation.abort()
    try { web.dismiss() } catch {}
    if (error) rejectResult(error); else resolveResult(value)
  }
  const abort = () => stop(null)
  signal?.addEventListener("abort", abort)
  if (signal?.aborted) stop(null)
  const unchanged = (uid: string) => accountCredentialVersion(uid) === (versions.get(uid) ?? null)
    && accountCredentialGeneration(uid) === (generations.get(uid) ?? 0)

  async function readCookies(): Promise<WebCookie[]> {
    const merged = new Map<string, WebCookie>()
    for (const url of [`${RACCOON_ROOT}/`, `${RACCOON_ROOT}/api/web/auth/v1/user_info`]) {
      try {
        const list = await web.getCookies(url)
        for (const item of Array.isArray(list) ? list : []) {
          merged.set(`${item.name}|${item.domain}|${item.path}|${item.value}`, item)
        }
      } catch { /* Ignore transient cookie store errors during navigation. */ }
    }
    return [...merged.values()]
  }

  async function session(): Promise<RaccoonWebSession | null> {
    let page: PageSession | null = null
    try { page = await web.evaluateJavaScript<PageSession | null>(READ_RACCOON_WEB_SESSION) }
    catch { page = null }
    const cookies = await readCookies()
    if (!page && !cookies.length) return null
    return selectRaccoonWebSession(cookies, page)
  }

  function probe(force = false): Promise<void> {
    if (ended) return Promise.resolve()
    if (checking && inFlightProbe) return inFlightProbe
    checking = true
    const probeToken = ++activeProbeToken
    const run = (async () => {
      try {
        if (expectedUid && accountCredentialVersion(expectedUid) === null) throw new WebLoginFailure("账户已移除，请重新添加")
        let captured: RaccoonWebSession | null
        try { captured = await session() }
        catch (error) { if (error instanceof WebLoginFailure) throw error; return } // A document may be replaced during login.
        if (!captured || ended) return
        if (!force && captured.accessToken === lastToken && Date.now() - lastAttempt < 2_500) return
        lastToken = captured.accessToken; lastAttempt = Date.now()
        let profile: { id: string; name: string }
        try { profile = await raccoonUserInfo(captured.accessToken, validation.signal) }
        catch (error) {
          if (ended) return
          if (error instanceof RaccoonError && (error.status === 401 || error.status === 403 || Number(error.code) === 200901)) {
            lastProblem = "官网授权尚未完成，请在官网完成登录与确认后重试"
          } else {
            // Keep the WebView open across transient network blips while the user is signing in.
            lastProblem = "暂未能校验官网用户身份，正在重试…"
          }
          return
        }
        if (ended) return
        const uid = expectedUid ?? await raccoonWebUid(profile.id)
        if (ended) return
        if (expectedUid && accountCredentialVersion(expectedUid) === null) throw new WebLoginFailure("账户已移除，请重新添加")
        const previous = expected ?? credential(uid)
        if (previous) {
          if (previous.site !== "raccoon") throw new WebLoginFailure("账号来源冲突，未覆盖原凭据")
          let previousId = previous.upstreamUid
          if (!previousId) {
            // v1.1.0 phone-hash IDs are retained only after server-side identity verification.
            try { previousId = (await raccoonUserInfo(previous.accessToken, validation.signal)).id }
            catch { throw new WebLoginFailure("旧账号身份暂时无法验证，请使用添加入口网页登录；原账号与记录已保留") }
          }
          if (previousId !== profile.id) throw new WebLoginFailure("网页中的用户 UID 与所选账户不一致，未覆盖原凭据")
        }
        let current: RaccoonWebSession | null
        try { current = await session() }
        catch (error) { if (error instanceof WebLoginFailure) throw error; current = captured }
        if (ended || signal?.aborted) return
        if (current && (current.accessToken !== captured.accessToken || current.authKind !== captured.authKind || current.refreshToken !== captured.refreshToken))
          return // The official page changed accounts while the profile was being checked.
        const chosen = current ?? captured
        const latestVersion = accountCredentialVersion(uid)
        if (!expectedUid && !unchanged(uid) && latestVersion === null) throw new WebLoginFailure("账户已被移除，请重新打开网页登录")
        const value: Credential = { uid, upstreamUid: profile.id, nickname: previous?.nickname || profile.name, site: "raccoon",
          enterpriseId: "", domain: "xiaohuanxiong.com", accessToken: chosen.accessToken, refreshToken: chosen.refreshToken,
          authKind: chosen.authKind, expiresAt: webExpiresAt(chosen.accessToken) }
        try {
          if (latestVersion === null) saveCredential(value)
          else saveCredentialIfCurrent(value, latestVersion)
        } catch (error) {
          throw new WebLoginFailure(error instanceof Error && error.message ? error.message : "Codebuddy账号凭据保存失败，请重试")
        }
        stop(value)
      } catch (error) {
        if (!ended) stop(null, error instanceof WebLoginFailure ? error : new WebLoginFailure("Codebuddy网页登录未完成，请重试"))
      } finally {
        if (activeProbeToken === probeToken) {
          checking = false
          inFlightProbe = null
        }
      }
    })()
    inFlightProbe = run
    return run
  }

  try {
    if (ended) return await result
    // Allow first-party xiaohuanxiong.com (including /work; check-in API is blocked via content rule)
    // and trusted HTTPS OAuth/SSO providers used during sign-in.
    web.onNavigationAction = action => {
      try {
        const url = new URL(action.url ?? "")
        if (url.protocol === "about:" && url.pathname === "blank") return "allow"
        if (url.protocol !== "https:" || url.username || url.password) return "cancel"
        if (action.isMainFrame === false) return "allow"
        if (!isAllowedLoginHost(url.hostname)) return "cancel"
        return "allow"
      } catch { return "cancel" }
    }
    // This rule, unlike navigation filtering, also prevents the known check-in subrequest.
    await web.addContentRuleList({ id: "raccoon-login-no-checkin", rules: [{
      trigger: { "url-filter": "^https://xiaohuanxiong[.]com/api/web/office/v3/setting_info([?].*)?$" }, action: { type: "block" },
    }] })
    if (ended) return await result
    interval = setInterval(() => { void probe() }, 500)
    deadline = setTimeout(() => stop(null, new WebLoginFailure("网页登录已超时，请重新打开")), 15 * 60_000)
    void web.loadURL(RACCOON_WEB_LOGIN_URL).then(loaded => {
      if (!loaded && !ended) loadFailed = true
    }).catch(() => { if (!ended) loadFailed = true })
    void web.present({ navigationTitle: "官网登录" }).then(async () => {
      if (ended) return
      // Give any in-flight verification a chance to finish, then run one final probe before closing.
      if (inFlightProbe) {
        await Promise.race([inFlightProbe, new Promise<void>(resolve => setTimeout(resolve, 4_000))])
      }
      if (!ended) {
        await Promise.race([probe(true), new Promise<void>(resolve => setTimeout(resolve, 4_000))])
      }
      if (!ended) {
        const message = lastProblem || (loadFailed ? "Codebuddy官网登录页未能加载，请检查网络后重试" : "")
        stop(null, message ? new WebLoginFailure(message) : undefined)
      }
    }).catch(() => stop(null, new WebLoginFailure("网页登录窗口未能打开，请更新 Scripting 后重试")))
    return await result
  } catch (error) {
    stop(null)
    // Only our fixed, credential-free messages may be shown outside the browser.
    if (error instanceof WebLoginFailure) throw error
    throw new WebLoginFailure("Codebuddy网页登录未能完成，请检查网络并更新 Scripting 后重试")
  } finally {
    ended = true
    signal?.removeEventListener("abort", abort)
    if (interval !== null) clearInterval(interval)
    if (deadline !== null) clearTimeout(deadline)
    try { validation.abort() } catch {}
    try { web.dispose() } catch {}
    activeWebLogin = false
  }
}

export const RACCOON_WEB_CHECKIN_URL = `${RACCOON_ROOT}/work/home?lang=zh`

/** Opens the official Raccoon workspace page for manual daily-point claim (with slider CAPTCHA),
 *  then verifies whether today's daily points were actually granted. */
export async function openRaccoonWebCheckin(uid: string): Promise<boolean> {
  if (activeWebLogin) throw new WebLoginFailure("Codebuddy网页窗口正在使用中，请先关闭当前页面")
  const saved = credential(uid)
  if (!saved || saved.site !== "raccoon" || accountCredentialVersion(uid) === null) {
    throw new WebLoginFailure("所选Codebuddy账户已移除，请重新添加")
  }
  const beforeBalance = await raccoonBalance(saved).catch(() => accounts().find(item => item.uid === uid)?.credits)
  let web: WebViewController
  try { web = new WebViewController() }
  catch { throw new WebLoginFailure("网页签到窗口不可用，请前往 xiaohuanxiong.com 手动领取积分") }
  activeWebLogin = true
  let claimed = false
  let polling = false
  let closed = false
  let timer: ReturnType<typeof setInterval> | null = null
  const stopPolling = () => {
    closed = true
    if (timer !== null) {
      clearInterval(timer)
      timer = null
    }
  }
  try {
    void web.loadURL(RACCOON_WEB_CHECKIN_URL).catch(() => {})
    timer = setInterval(() => {
      if (closed || polling) return
      polling = true
      void verifyRaccoonDailyClaim(uid, beforeBalance)
        .then(ok => {
          if (ok && !closed) {
            claimed = true
            stopPolling()
            try { web.dismiss() } catch {}
          }
        })
        .catch(() => {})
        .finally(() => { polling = false })
    }, 2_500)
    await web.present({ navigationTitle: "CodeBuddy 领取每日积分" })
  } finally {
    stopPolling()
    try { web.dispose() } catch {}
    activeWebLogin = false
  }
  if (claimed) return true
  return verifyRaccoonDailyClaim(uid, beforeBalance)
}
