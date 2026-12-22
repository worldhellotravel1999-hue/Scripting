import { AbortController, type AbortSignal } from "scripting"
import { accountCredentialGeneration, accountCredentialVersion, accounts, captureCredentialGenerations, credential, saveCredential, saveCredentialIfCurrent, type Credential } from "./store"
import { RACCOON_ROOT, RaccoonError, confirmRaccoonClaimed, freshRaccoonCredential, raccoonBalance, raccoonUserInfo, verifyRaccoonDailyClaim } from "./raccoon"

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

export const RACCOON_WEB_CHECKIN_URL = `${RACCOON_ROOT}/work`

type WebClaimStatus = {
  state: "running" | "popup" | "claimed" | "already" | "error"
  points?: number
  msg?: string
}

const RACCOON_DESKTOP_SAFARI_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15"

function buildRaccoonClaimScript(accessToken: string, authKind: "iam" | "legacy" | undefined): string {
  const tokenJson = JSON.stringify(accessToken)
  const kindJson = JSON.stringify(authKind === "iam" ? "iam" : "legacy")
  return `
(function() {
  if (window.__wfClaimStarted) return window.__wfClaimStatus || { state: "running" };
  window.__wfClaimStarted = true;
  window.__wfClaimStatus = { state: "running" };
  var TK = ${tokenJson};
  var KIND = ${kindJson};
  try {
    if (KIND === "iam") {
      localStorage.setItem("xhx_token", TK);
      sessionStorage.setItem("xhx_token", TK);
    } else {
      localStorage.setItem("raccoon_token", TK);
      sessionStorage.setItem("raccoon_token", TK);
    }
  } catch (e) {}
  var H = {
    "Content-Type": "application/json",
    "Accept": "application/json",
    "Authorization": "Bearer " + TK,
    "X-Client-Platform": "web",
    "X-Raccoon-Language": "zh"
  };
  function popupVisible() {
    var pop = document.getElementById("aliyunCaptcha-window-popup");
    if (!pop) return false;
    var rects = pop.getClientRects();
    if (!rects || !rects.length) return false;
    var st = window.getComputedStyle(pop);
    return st.display !== "none" && st.visibility !== "hidden" && Number(st.opacity || "1") > 0.01;
  }
  (async function() {
    var obsTimer = null;
    try {
      window.AliyunCaptchaConfig = window.AliyunCaptchaConfig || { region: "cn", prefix: "hk1r5l" };
      if (!window.initAliyunCaptcha) {
        await new Promise(function(resolve, reject) {
          var existing = document.querySelector('script[src*="AliyunCaptcha.js"]');
          var s = existing || document.createElement("script");
          var t = setTimeout(function() { reject(new Error("sdk-timeout")); }, 15000);
          function done() {
            clearTimeout(t);
            if (window.initAliyunCaptcha) resolve();
            else reject(new Error("sdk-load"));
          }
          s.addEventListener("load", done, { once: true });
          s.addEventListener("error", function() { clearTimeout(t); reject(new Error("sdk-load")); }, { once: true });
          if (!existing) {
            s.src = "https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js";
            s.async = true;
            (document.head || document.documentElement).appendChild(s);
          } else if (window.initAliyunCaptcha) {
            done();
          }
        });
      }
      var prepResp = await fetch("/api/web/points/v2/daily-claim/prepare", {
        method: "POST",
        credentials: "include",
        headers: H,
        body: "{}"
      });
      var prep = await prepResp.json().catch(function() { return null; });
      var prepCode = prep && typeof prep.code !== "undefined" ? Number(prep.code) : -1;
      if (prepCode === 1000204) {
        window.__wfClaimStatus = { state: "already", points: 0 };
        return;
      }
      if (prepCode !== 0 && prepCode !== 200) {
        window.__wfClaimStatus = { state: "error", msg: (prep && (prep.message || prep.msg)) || ("prepare-" + prepCode) };
        return;
      }
      var tok = prep && prep.data && prep.data.claim_token;
      if (!tok) {
        window.__wfClaimStatus = { state: "already", points: 0 };
        return;
      }
      var el = document.getElementById("wfCap");
      if (!el) {
        el = document.createElement("div");
        el.id = "wfCap";
        el.style.cssText = "position:fixed;left:0;top:0;z-index:2147483646;";
        (document.body || document.documentElement).appendChild(el);
      }
      var btn = document.getElementById("wfCapBtn");
      if (!btn) {
        btn = document.createElement("button");
        btn.id = "wfCapBtn";
        btn.type = "button";
        btn.style.cssText = "position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;";
        (document.body || document.documentElement).appendChild(btn);
      }
      obsTimer = setInterval(function() {
        if (window.__wfClaimStatus && (window.__wfClaimStatus.state === "running" || window.__wfClaimStatus.state === "popup")) {
          if (popupVisible()) window.__wfClaimStatus = { state: "popup" };
        }
      }, 250);
      await new Promise(function(resolve, reject) {
        var settled = false;
        var timeoutId = setTimeout(function() {
          if (!settled) {
            settled = true;
            reject(new Error("captcha-timeout"));
          }
        }, 55000);
        function finishOk(pts, already) {
          if (settled) return;
          settled = true;
          clearTimeout(timeoutId);
          window.__wfClaimStatus = already ? { state: "already", points: 0 } : { state: "claimed", points: pts };
          resolve();
        }
        function finishErr(msg) {
          if (settled) return;
          settled = true;
          clearTimeout(timeoutId);
          reject(new Error(msg));
        }
        try {
          window.initAliyunCaptcha({
            SceneId: "1pkmy0x3",
            prefix: "hk1r5l",
            mode: "popup",
            element: "#wfCap",
            button: "#wfCapBtn",
            language: "cn",
            slideStyle: { width: 320, height: 40 },
            rem: Math.min(1, Math.max(0.75, ((window.innerWidth || 360) - 32) / 320)),
            getInstance: function(inst) {
              window.__wfCapInst = inst;
              setTimeout(function() {
                if (!settled) {
                  try { btn.click(); } catch (e) {}
                }
              }, 350);
            },
            captchaVerifyCallback: async function(captchaParam) {
              try {
                var cResp = await fetch("/api/web/points/v2/daily-claim", {
                  method: "POST",
                  credentials: "include",
                  headers: H,
                  body: JSON.stringify({ claim_token: tok, captcha_param: captchaParam })
                });
                var c = await cResp.json().catch(function() { return null; });
                var code = c && typeof c.code !== "undefined" ? Number(c.code) : -1;
                if (code === 0 || code === 200) {
                  var g = Number(c && c.data && c.data.granted_points) || 0;
                  finishOk(g, g <= 0);
                  return { captchaResult: true, bizResult: true };
                }
                if (code === 1000204) {
                  finishOk(0, true);
                  return { captchaResult: true, bizResult: true };
                }
                if (code === 1000201) {
                  window.__wfClaimStatus = { state: "popup" };
                  return { captchaResult: false, bizResult: false };
                }
                finishErr((c && (c.message || c.msg)) || ("claim-" + code));
                return { captchaResult: code === 1000206, bizResult: false };
              } catch (err) {
                finishErr(err && err.message ? err.message : String(err));
                return { captchaResult: false, bizResult: false };
              }
            },
            onBizResultCallback: function() {},
            onError: function(err) {
              finishErr("captcha-error:" + (err && (err.msg || err.message || err.code) || String(err)));
            },
            onClose: function() {
              if (!settled && window.__wfClaimStatus && window.__wfClaimStatus.state === "popup") {
                finishErr("user-closed-captcha");
              }
            }
          });
        } catch (err) {
          finishErr(err && err.message ? err.message : String(err));
        }
        setTimeout(function() {
          if (!settled && !window.__wfCapInst) {
            try { btn.click(); } catch (e) {}
          }
        }, 900);
      });
    } catch (err) {
      if (!window.__wfClaimStatus || (window.__wfClaimStatus.state !== "claimed" && window.__wfClaimStatus.state !== "already")) {
        window.__wfClaimStatus = { state: "error", msg: err && err.message ? err.message : String(err) };
      }
    } finally {
      if (obsTimer !== null) clearInterval(obsTimer);
    }
  })();
  return window.__wfClaimStatus;
})();
`
}

async function seedRaccoonWebCookies(web: WebViewController, account: Credential): Promise<void> {
  const expiresDate = new Date(Date.now() + 7 * 86_400_000)
  const primaryName = account.authKind === "iam" ? "xhx_token" : "raccoon_token"
  const cookies: Array<{ name: string; value: string; domain: string }> = [
    { name: primaryName, value: account.accessToken, domain: ".xiaohuanxiong.com" },
    { name: primaryName, value: account.accessToken, domain: "xiaohuanxiong.com" },
  ]
  if (account.authKind !== "iam" && account.refreshToken) {
    cookies.push(
      { name: "raccoon_refresh_token", value: account.refreshToken, domain: ".xiaohuanxiong.com" },
      { name: "raccoon_refresh_token", value: account.refreshToken, domain: "xiaohuanxiong.com" },
    )
  }
  for (const item of cookies) {
    try {
      await web.setCookie({
        name: item.name,
        value: item.value,
        domain: item.domain,
        path: "/",
        isSecure: true,
        isHTTPOnly: false,
        isSessionOnly: false,
        expiresDate,
      })
    } catch { /* Compatible fallback if an older runtime rejects optional cookie attributes. */ }
  }
}

/** Runs the Raccoon daily-point claim inside an isolated WebView context (matching raccoon-gateway WBClaimRunner):
 *  injects account cookies + desktop layout so mobile "official App required" gates never trigger,
 *  passes AliyunCaptcha 2.0 silently in the background when risk score permits, and only presents
 *  the WebView modal if an interactive slider CAPTCHA popup actually appears. */
export async function openRaccoonWebCheckin(uid: string): Promise<boolean> {
  if (activeWebLogin) throw new WebLoginFailure("Codebuddy网页窗口正在使用中，请先关闭当前页面")
  const account = await freshRaccoonCredential(uid)
  if (!account || account.site !== "raccoon" || accountCredentialVersion(uid) === null) {
    throw new WebLoginFailure("所选Codebuddy账户已移除，请重新添加")
  }
  const beforeBalance = await raccoonBalance(account).catch(() => accounts().find(item => item.uid === uid)?.credits)
  let web: WebViewController
  try {
    web = new WebViewController({
      ephemeral: true,
      preferredContentMode: "desktop",
      settings: {
        inactiveSchedulingPolicy: "none",
        customUserAgent: RACCOON_DESKTOP_SAFARI_UA,
      },
    })
  } catch {
    try { web = new WebViewController({ ephemeral: true }) }
    catch { throw new WebLoginFailure("网页签到窗口不可用，请更新 Scripting 后重试") }
  }
  activeWebLogin = true
  let presented = false
  let presentDone: Promise<void> | null = null
  let dismissedByUser = false
  try {
    try {
      await web.setSettings({
        inactiveSchedulingPolicy: "none",
        customUserAgent: RACCOON_DESKTOP_SAFARI_UA,
      })
    } catch {
      try { web.setCustomUserAgent(RACCOON_DESKTOP_SAFARI_UA) } catch {}
    }
    await seedRaccoonWebCookies(web, account)
    const loaded = await Promise.race([
      web.loadURL(RACCOON_WEB_CHECKIN_URL).catch(() => false),
      new Promise<boolean>(resolve => setTimeout(() => resolve(false), 20_000)),
    ])
    if (!loaded) {
      await Promise.race([
        web.waitForLoad({ timeout: 8 }).catch(() => false),
        new Promise<boolean>(resolve => setTimeout(() => resolve(false), 8_500)),
      ])
    }
    const claimScript = buildRaccoonClaimScript(account.accessToken, account.authKind)
    await web.evaluateJavaScript(`return ${claimScript}`).catch(() => null)

    const presentIfNeeded = () => {
      if (presented) return
      presented = true
      presentDone = web.present({ navigationTitle: "CodeBuddy 安全验证领取" }).then(() => {
        dismissedByUser = true
      }).catch(() => {
        dismissedByUser = true
      })
    }

    const silentDeadline = Date.now() + 8_000
    const hardDeadline = Date.now() + 65_000
    while (Date.now() < hardDeadline) {
      if (presented && dismissedByUser) break
      await new Promise<void>(resolve => setTimeout(resolve, 400))
      let status: WebClaimStatus | null = null
      try {
        status = await web.evaluateJavaScript<WebClaimStatus | null>(
          `return window.__wfClaimStatus || (window.__wfClaimStarted ? { state: "running" } : null)`
        )
      } catch {
        status = null
      }
      if (!status) {
        // Navigation/redirect may have replaced the document once; re-inject on xiaohuanxiong.com.
        try {
          await web.evaluateJavaScript(`if (location.hostname.endsWith("xiaohuanxiong.com")) { ${claimScript} }`)
        } catch {}
        if (Date.now() > silentDeadline && !presented) presentIfNeeded()
        continue
      }
      if (status.state === "claimed" || status.state === "already") {
        if (presented) {
          try { web.dismiss() } catch {}
        }
        await confirmRaccoonClaimed(uid)
        return true
      }
      if (status.state === "popup") {
        presentIfNeeded()
        continue
      }
      if (status.state === "error") {
        // If silent injection failed (e.g. CSP or captcha widget needs visible viewport), open page for user once.
        if (!presented && status.msg !== "user-closed-captcha") {
          presentIfNeeded()
          try {
            await web.evaluateJavaScript(`window.__wfClaimStarted = false; window.__wfClaimStatus = null;`)
            await web.evaluateJavaScript(`return ${claimScript}`)
          } catch {}
          continue
        }
        break
      }
      if (Date.now() > silentDeadline && !presented) {
        presentIfNeeded()
      }
    }
    if (presented && presentDone && !dismissedByUser) {
      try { web.dismiss() } catch {}
      await Promise.race([presentDone, new Promise<void>(resolve => setTimeout(resolve, 1_500))])
    }
  } finally {
    try { web.dismiss() } catch {}
    try { web.dispose() } catch {}
    activeWebLogin = false
  }
  return verifyRaccoonDailyClaim(uid, beforeBalance)
}
