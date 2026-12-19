import { type AbortSignal } from "scripting"
import { accountCredentialGeneration, accountCredentialVersion, accounts, captureCredentialGenerations, credential, saveCredential, saveCredentialIfCurrent, type Credential } from "./store"
import { RACCOON_ROOT, raccoonUserInfo } from "./raccoon"
import { raccoonWebUid, selectRaccoonWebSession, type RaccoonWebSession } from "./raccoonWebLogin"

class KeychainLoginFailure extends Error {}
const invalid = () => new KeychainLoginFailure("所选记录不是明确来源的有效 Codebuddy 登录凭据")
const changed = () => new KeychainLoginFailure("账户已移除或凭据已更新，请重新选择登录凭据")
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value)
const owns = (value: Record<string, unknown>, key: string) => Object.prototype.hasOwnProperty.call(value, key)
const validToken = (value: unknown): value is string => typeof value === "string" && /^[\x21-\x7e]{1,16384}$/.test(value)

// Generic exports require explicit first-party source: IAM must be named; legacy needs its pair.
function parseSession(raw: string): RaccoonWebSession {
  if (typeof raw !== "string" || raw.length > 65_536 || new TextEncoder().encode(raw).length > 65_536) throw invalid()
  let value: unknown
  try { value = JSON.parse(raw) } catch { throw invalid() }
  if (!object(value)) throw invalid()
  const layers = [value]
  const wrappers = ["data", "credential"].filter(key => owns(value, key))
  if (wrappers.length > 1) throw invalid()
  if (wrappers.length) {
    const inner = value[wrappers[0]]
    if (!object(inner) || owns(inner, "data") || owns(inner, "credential")) throw invalid()
    layers.push(inner)
  }
  let trusted = false
  for (const layer of layers) {
    if (owns(layer, "site")) {
      if (layer.site !== "raccoon" && layer.site !== "codebuddy") throw invalid()
      trusted = true
    }
    if (owns(layer, "domain")) {
      if (layer.domain !== "xiaohuanxiong.com" && layer.domain !== RACCOON_ROOT) throw invalid()
      trusted = true
    }
  }
  const fields = layers[layers.length - 1]
  // A wrapper may describe the source, but may not hide another set of tokens.
  if (layers.length > 1 && ["xhx_token", "raccoon_token", "raccoon_refresh_token", "accessToken", "access_token"].some(key => owns(layers[0], key))) throw invalid()
  const exact = ["xhx_token", "raccoon_token", "raccoon_refresh_token"].some(key => owns(fields, key))
  let iam: string | null = null, legacy: string | null = null, refresh: string | null = null
  if (exact) {
    for (const key of ["xhx_token", "raccoon_token", "raccoon_refresh_token"]) {
      if (owns(fields, key) && !validToken(fields[key])) throw invalid()
    }
    iam = owns(fields, "xhx_token") ? fields.xhx_token as string : null
    legacy = owns(fields, "raccoon_token") ? fields.raccoon_token as string : null
    refresh = owns(fields, "raccoon_refresh_token") ? fields.raccoon_refresh_token as string : null
    if (owns(fields, "authKind") && fields.authKind !== (iam !== null ? "iam" : "legacy")) throw invalid()
    if (["accessToken", "access_token", "refreshToken", "refresh_token"].some(key => owns(fields, key))) throw invalid()
  } else {
    if (!trusted || !validToken(fields.accessToken)) throw invalid()
    if (fields.authKind !== "iam" && fields.authKind !== "legacy" && owns(fields, "authKind")) throw invalid()
    // v1.1.0 exports had no authKind: only an explicit legacy token pair is compatible.
    if (!owns(fields, "authKind") && !validToken(fields.refreshToken)) throw invalid()
    if (owns(fields, "access_token") || owns(fields, "refresh_token")) throw invalid()
    if (fields.authKind === "iam") iam = fields.accessToken
    else {
      legacy = fields.accessToken
      if (!validToken(fields.refreshToken)) throw invalid()
      refresh = fields.refreshToken
    }
  }
  // Legacy refresh is kept only with its explicit legacy pair, never mixed into IAM.
  if (iam === null && !validToken(refresh)) throw invalid()
  const session = selectRaccoonWebSession([], { origin: RACCOON_ROOT, iam, legacy, refresh })
  if (!session) throw invalid()
  return session
}

function expiresAt(token: string): number {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")
    const exp = JSON.parse(atob(part.padEnd(Math.ceil(part.length / 4) * 4, "="))).exp
    if (typeof exp === "number" && Number.isFinite(exp * 1000) && exp > 0) return exp * 1000
  } catch { /* Opaque token: its expiry is unknown, not an invented six-hour IAM lifetime. */ }
  return Number.MAX_SAFE_INTEGER
}
let importing = false

/** One user-selected secret; fixed read-only first-party verification, no login/refresh/check-in APIs. */
export async function importRaccoonFromKeychain(expectedUid: string | undefined, signal: AbortSignal | undefined,
  confirmReplacement: (name: string) => Promise<boolean>): Promise<Credential | null> {
  if (signal?.aborted) return null
  if (importing) throw new KeychainLoginFailure("Codebuddy凭据选择正在进行，请先完成或取消")
  importing = true
  try {
    const generations = captureCredentialGenerations()
    const versions = new Map(accounts().map(item => [item.uid, accountCredentialVersion(item.uid)]))
    const unchanged = (uid: string) => accountCredentialVersion(uid) === (versions.get(uid) ?? null)
      && accountCredentialGeneration(uid) === (generations.get(uid) ?? 0)
    const guard = (uid?: string) => {
      if (expectedUid && !unchanged(expectedUid) || uid && !unchanged(uid)) throw changed()
    }
    if (expectedUid) {
      const expected = credential(expectedUid)
      if (versions.get(expectedUid) == null || !expected || expected.site !== "raccoon"
        || !accounts().some(item => item.uid === expectedUid && item.site === "raccoon")) throw changed()
    }
    const pickOptions = { title: "选择登录凭据", prompt: "请选择来自当前官网的登录凭据，不支持其他站点或来源不明的记录。" }
    let raw: string | null
    try { raw = await Keychain.pick(pickOptions) }
    catch (cause) {
      if (!String(cause).includes("picker host")) throw cause
      await new Promise<void>(resolve => setTimeout(resolve, 500))
      try { raw = await Keychain.pick(pickOptions) }
      catch (retryCause) {
        if (String(retryCause).includes("picker host")) {
          throw new KeychainLoginFailure("钥匙串选择窗口未恢复，请返回脚本列表重新运行后再试")
        }
        throw retryCause
      }
    }
    if (signal?.aborted || raw === null) return null
    guard()
    const session = parseSession(raw)
    let profile: { id: string; name: string }
    try { profile = await raccoonUserInfo(session.accessToken, signal) }
    catch { if (signal?.aborted) return null; throw new KeychainLoginFailure("无法校验Codebuddy官网用户身份，请在官网完成授权后重试") }
    if (signal?.aborted) return null
    guard()
    const uid = expectedUid ?? await raccoonWebUid(profile.id)
    if (signal?.aborted) return null
    guard(uid)
    const version = versions.get(uid) ?? null
    const previous = version === null ? null : credential(uid)
    if (version !== null) {
      if (!previous || previous.site !== "raccoon" || !accounts().some(item => item.uid === uid && item.site === "raccoon"))
        throw new KeychainLoginFailure("账号来源冲突或原凭据不可读，未覆盖原凭据")
      let previousId = previous.upstreamUid
      if (!previousId) {
        try { previousId = (await raccoonUserInfo(previous.accessToken, signal)).id }
        catch { if (signal?.aborted) return null; throw new KeychainLoginFailure("旧账号身份暂时无法验证，原账号与记录已保留") }
        if (signal?.aborted) return null
        guard(uid)
      }
      if (previousId !== profile.id) throw new KeychainLoginFailure("所选凭据的官网用户 UID 与原账户不一致，未覆盖原凭据")
      const confirmed = await confirmReplacement(previous.nickname.trim() || profile.name || uid)
      if (signal?.aborted || !confirmed) return null
      guard(uid)
    }
    if (signal?.aborted) return null
    guard(uid)
    const value: Credential = { uid, upstreamUid: profile.id, nickname: previous?.nickname || profile.name,
      site: "raccoon", domain: "xiaohuanxiong.com", enterpriseId: "", accessToken: session.accessToken,
      refreshToken: session.refreshToken, authKind: session.authKind, expiresAt: expiresAt(session.accessToken) }
    if (version === null) saveCredential(value)
    else saveCredentialIfCurrent(value, version)
    return value
  } catch (error) {
    if (signal?.aborted) return null
    if (error instanceof KeychainLoginFailure) throw error
    // Native/network/storage errors can contain raw values. Only fixed messages cross this boundary.
    throw new KeychainLoginFailure("Codebuddy凭据导入未完成，请检查所选记录并重试")
  } finally { importing = false }
}
