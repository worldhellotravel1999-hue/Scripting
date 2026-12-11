import { compactUsage, validArchive, type UsageArchive } from "./usageArchive"

export type Site = "cn" | "intl" | "workbuddy"

export type Credential = {
  uid: string
  nickname: string
  avatarUrl?: string
  site: Site
  domain: string
  enterpriseId: string
  accessToken: string
  refreshToken: string
  expiresAt: number
  savedAt?: number
}

export type Account = Pick<Credential, "uid" | "nickname" | "avatarUrl" | "site" | "enterpriseId"> & {
  avatarCheckedAt?: number
  enabled?: boolean
  credits?: number
  total?: number
  checkedIn?: string
  updatedAt?: number
  balanceHistory?: BalanceSnapshot[]
  error?: string
}

export type RequestRecord = {
  at: number
  model: string
  accountUid?: string
  requestId?: string
  rejected?: boolean
  ok?: boolean
  tokens?: number
  durationMs?: number
  creditsSpent?: number
  cacheHitTokens?: number
  cacheMissTokens?: number
}

export type BalanceSnapshot = { day: string; at: number; credits: number }

export type ModelEntry = { id: string; name: string; realm: "cn" | "global"; uids: string[] }
export type ModelLock = { uid: string; model: string; until: number; reason: string; estimated: boolean }

const ACCOUNTS = "wb2api.local.accounts"
const RECORDS = "wb2api.local.requests"
const USAGE_ARCHIVE = "wb2api.local.usage-archive"
const SECRET = "wb2api.local.account."
const SERVICE = "wb2api.local.service"
const CATALOG = "wb2api.local.catalog"
const CATALOG_ACCOUNTS = "wb2api.local.catalog-accounts"
const HOST = "wb2api.local.host"
const PORT = "wb2api.local.port"
const MODEL_LOCKS = "wb2api.local.model-locks"
const ACCOUNT_ROTATION = "wb2api.local.account-rotation"
const FIXED_ACCOUNT = "wb2api.local.fixed-account"
const CREDENTIAL_SYNC = "wb2api.local.credential-sync"
const CREDENTIAL_CLEANUP = "wb2api.local.credential-cleanup"
const CLOUD_INDEX = "wb2api.local.account-index"
const CLOUD_SECRET = "wb2api.sync.account."
const GLOBAL_ACCOUNT_ENABLED = "wb2api.local.global-account-enabled"

const storeListeners = new Set<() => void>()

export function subscribeStore(listener: () => void): () => void {
  storeListeners.add(listener)
  return () => { storeListeners.delete(listener) }
}

function notifyStore() {
  for (const listener of [...storeListeners]) {
    try { listener() }
    catch (error) { console.warn("存储变更通知失败", error) }
  }
}

export function normalizeAvatarUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const text = value.trim()
  if (!text || text.length > 4096) return undefined
  try {
    const url = new URL(text.startsWith("//") ? `https:${text}` : text)
    if (url.protocol === "https:" && !url.username && !url.password) return url.href
  } catch { /* Leave unusable images out of the account metadata. */ }
  return undefined
}

export function accounts(): Account[] {
  const stored = Storage.get<unknown>(ACCOUNTS)
  if (stored == null) return []
  if (!Array.isArray(stored)) throw new Error("账号列表格式异常，请检查已保存的数据")
  return stored.map((item: any) => {
    if (!item || typeof item.uid !== "string" || !/^[\w-]{1,64}$/.test(item.uid)
      || (item.site !== "cn" && item.site !== "intl" && item.site !== "workbuddy"))
      throw new Error("账号列表缺少有效 UID 或站点，请检查已保存的数据")
    const { avatarUrl: rawAvatar, ...metadata } = item
    const avatarUrl = normalizeAvatarUrl(rawAvatar)
    return { ...metadata, ...(avatarUrl ? { avatarUrl } : {}),
      nickname: typeof item.nickname === "string" && item.nickname.trim() ? item.nickname : item.uid,
      enterpriseId: typeof item.enterpriseId === "string" ? item.enterpriseId : "",
      enabled: item.enabled === "false" ? false : item.enabled } as Account
  })
}

// Undefined preserves the historical default (new accounts participate in HTTP).
export function globalAccountEnabled(): boolean | undefined {
  const value = Storage.get<boolean>(GLOBAL_ACCOUNT_ENABLED)
  return typeof value === "boolean" ? value : undefined
}

export function setAllAccountsEnabled(enabled: boolean): void {
  const previous = globalAccountEnabled()
  const oldAccounts = accounts()
  if (!Storage.set(GLOBAL_ACCOUNT_ENABLED, enabled)) throw new Error("全局账号授权设置保存失败")
  try {
    if (!Storage.set(ACCOUNTS, oldAccounts.map(item => ({ ...item, enabled })))) throw new Error("账号授权保存失败")
  } catch (error) {
    let restored = false
    try {
      if (previous === undefined) Storage.remove(GLOBAL_ACCOUNT_ENABLED)
      else Storage.set(GLOBAL_ACCOUNT_ENABLED, previous)
      restored = globalAccountEnabled() === previous
    }
    catch { /* Surface the same recovery failure whether the bridge returns false or throws. */ }
    if (!restored) throw new Error("账号授权保存失败，且全局默认设置回滚失败")
    throw error
  }
  notifyStore()
}

// Guards asynchronous authentication results within this script instance.
const credentialVersions = new Map<string, number>()
export function accountCredentialVersion(uid: string): number | null {
  return accounts().some(item => item.uid === uid) ? credentialVersions.get(uid) ?? 0 : null
}
function bumpCredentialVersion(uid: string) { credentialVersions.set(uid, (credentialVersions.get(uid) ?? 0) + 1) }
export function saveCredentialIfCurrent(value: Credential, version: number): void {
  if (accountCredentialVersion(value.uid) !== version) throw new Error("账号已移除或凭据已更新，请重新发起授权")
  saveCredential(value)
}

export const todayInChina = () => new Date(Date.now() + 8 * 60 * 60_000).toISOString().slice(0, 10)

export const credentialSyncEnabled = (): boolean => Storage.get<boolean>(CREDENTIAL_SYNC) === true
const keychainOptions = (synchronizable: boolean) => ({ synchronizable })
const keychainWriteOptions = (synchronizable: boolean) => synchronizable
  ? { synchronizable: true, accessibility: "first_unlock" as const }
  : { synchronizable: false, accessibility: "first_unlock_this_device" as const }
const namedKey = (prefix: string, uid: string, nickname: string) => `${prefix}${uid} · ${nickname.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 32) || uid}`
const secretKey = (uid: string, nickname: string) => namedKey(SECRET, uid, nickname)
const cloudSecretKey = (uid: string, nickname: string) => namedKey(CLOUD_SECRET, uid, nickname)
const isAccountKey = (key: string, uid: string) => [SECRET, CLOUD_SECRET].some(prefix =>
  key === prefix + uid || key.startsWith(`${prefix}${uid} · `))

type CloudIndexEntry = { uid: string; key: string }

function cloudIndex(): CloudIndexEntry[] {
  const raw = Keychain.get(CLOUD_INDEX, keychainOptions(true))
  if (!raw) return []
  try {
    const entries = JSON.parse(raw) as CloudIndexEntry[]
    return Array.isArray(entries) ? entries.filter(item => typeof item?.uid === "string" && /^[\w-]{1,64}$/.test(item.uid)
      && typeof item.key === "string" && isAccountKey(item.key, item.uid)) : []
  } catch { return [] }
}

function writeCloudIndex(entries: CloudIndexEntry[]) {
  const options = keychainOptions(true)
  const previous = Keychain.get(CLOUD_INDEX, options)
  if (previous !== null) {
    try { if (!Array.isArray(JSON.parse(previous))) throw new Error() }
    catch { throw new Error("iCloud 账号索引格式异常，原索引已保留") }
  }
  const raw = JSON.stringify([...new Map(entries.map(item => [item.uid, item])).values()])
  if (!Keychain.set(CLOUD_INDEX, raw, keychainWriteOptions(true)) || Keychain.get(CLOUD_INDEX, options) !== raw) {
    if (previous === null) Keychain.remove(CLOUD_INDEX, options)
    else Keychain.set(CLOUD_INDEX, previous, keychainWriteOptions(true))
    throw new Error("iCloud 账号索引保存失败")
  }
}

const scopedSecretKeys = (synchronizable: boolean) => [...new Set([
  ...Keychain.keys(keychainOptions(synchronizable)).filter(key => key.startsWith(SECRET) || synchronizable && key.startsWith(CLOUD_SECRET)),
  ...(synchronizable ? cloudIndex().map(item => item.key) : []),
])]
const accountKeyCandidates = (synchronizable: boolean) => [...new Set([
  ...scopedSecretKeys(synchronizable),
  ...accounts().flatMap(item => synchronizable
    ? [cloudSecretKey(item.uid, item.nickname), secretKey(item.uid, item.nickname), SECRET + item.uid]
    : [secretKey(item.uid, item.nickname), SECRET + item.uid]),
])]
const secretKeys = (uid: string, synchronizable: boolean) => accountKeyCandidates(synchronizable).filter(key => isAccountKey(key, uid))

function parsedCredential(raw: string | null): Credential | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<Credential> | null
    if (!value || typeof value.uid !== "string" || !/^[\w-]{1,64}$/.test(value.uid)
      || (value.site !== "cn" && value.site !== "intl" && value.site !== "workbuddy")
      || typeof value.accessToken !== "string" || !value.accessToken.trim()) return null
    const { avatarUrl: rawAvatar, ...fields } = value
    const avatarUrl = normalizeAvatarUrl(rawAvatar)
    return { ...fields, ...(avatarUrl ? { avatarUrl } : {}), uid: value.uid, site: value.site, accessToken: value.accessToken,
      nickname: typeof value.nickname === "string" && value.nickname.trim() ? value.nickname : value.uid,
      domain: typeof value.domain === "string" ? value.domain : "",
      enterpriseId: typeof value.enterpriseId === "string" ? value.enterpriseId : "",
      refreshToken: typeof value.refreshToken === "string" ? value.refreshToken : "",
      expiresAt: typeof value.expiresAt === "number" && Number.isFinite(value.expiresAt) ? value.expiresAt : 0,
      ...(typeof value.savedAt === "number" && Number.isSafeInteger(value.savedAt) && value.savedAt > 0 ? { savedAt: value.savedAt } : { savedAt: undefined }) }
  } catch { return null }
}

const newerCredential = (value: Credential, other: Credential) =>
  (value.savedAt ?? 0) > (other.savedAt ?? 0) || (value.savedAt ?? 0) === (other.savedAt ?? 0) && value.expiresAt > other.expiresAt

export function restoreSyncedAccounts(): number {
  if (!credentialSyncEnabled()) return 0
  const existing = accounts()
  const known = new Set(existing.map(item => item.uid))
  const candidates = new Map<string, Credential>()
  for (const key of scopedSecretKeys(true)) {
    const value = parsedCredential(Keychain.get(key, keychainOptions(true)))
    if (!value || known.has(value.uid) || !isAccountKey(key, value.uid)) continue
    const previous = candidates.get(value.uid)
    if (!previous || newerCredential(value, previous)) candidates.set(value.uid, value)
  }
  const enabled = globalAccountEnabled()
  const added = [...candidates.values()].map(({ uid, nickname, site, enterpriseId, avatarUrl }) => ({
    uid, nickname, site, enterpriseId, enabled, ...(avatarUrl ? { avatarUrl } : {}),
  }))
  if (added.length && !Storage.set(ACCOUNTS, [...existing, ...added])) throw new Error("iCloud 账号列表恢复失败")
  if (added.length) notifyStore()
  return added.length
}

export function credentialStorageCounts(): { local: number; cloud: number } | null {
  try {
    const count = (sync: boolean) => {
      const uids = new Set<string>()
      const keys = sync ? scopedSecretKeys(true) : accountKeyCandidates(false)
      for (const key of keys) {
        const value = parsedCredential(Keychain.get(key, keychainOptions(sync)))
        if (value && isAccountKey(key, value.uid)) uids.add(value.uid)
      }
      return uids.size
    }
    return { local: count(false), cloud: count(true) }
  } catch { return null }
}

export function readableSyncedAccounts(): number | null { return credentialStorageCounts()?.cloud ?? null }

export function reconcileSyncedCredentials(onlyUid?: string): { removed: number; failed: number } {
  if (!credentialSyncEnabled()) return { removed: 0, failed: 0 }
  const localOptions = keychainOptions(false)
  const cloudOptions = keychainOptions(true)
  const cloudKeys = scopedSecretKeys(true)
  const ready: { uid: string; key: string; raw: string; obsolete: { key: string; sync: boolean; raw: string | null }[] }[] = []
  let failed = 0, removed = 0
  for (const account of accounts().filter(item => !onlyUid || item.uid === onlyUid)) {
    const uid = account.uid
    const canonical = cloudSecretKey(uid, account.nickname)
    const local = accountKeyCandidates(false).filter(key => isAccountKey(key, uid))
      .map(key => ({ key, sync: false, raw: Keychain.get(key, localOptions) }))
    const synced = [...new Set([canonical, ...cloudKeys.filter(key => isAccountKey(key, uid))])]
      .map(key => ({ key, sync: true, raw: Keychain.get(key, cloudOptions) }))
    const candidates = [...synced, ...local].map(item => ({ ...item, value: parsedCredential(item.raw) }))
      .filter(item => item.value?.uid === uid)
    const best = candidates.reduce<(typeof candidates)[number] | null>((chosen, item) =>
      !chosen || newerCredential(item.value!, chosen.value!) ? item : chosen, null)
    if (!best) { failed++; continue }
    const canonicalRaw = Keychain.get(canonical, cloudOptions)
    const canonicalValue = parsedCredential(canonicalRaw)
    if (canonicalValue?.uid !== uid || newerCredential(best.value!, canonicalValue)) {
      if (!Keychain.set(canonical, best.raw!, keychainWriteOptions(true)) || Keychain.get(canonical, cloudOptions) !== best.raw) {
        failed++
        continue
      }
    }
    ready.push({ uid, key: canonical, raw: best.raw!, obsolete: candidates.filter(item => !item.sync || item.key !== canonical) })
  }
  if (!ready.length) return { removed, failed }
  const index = cloudIndex()
  const nextIndex = [...index.filter(item => !ready.some(entry => entry.uid === item.uid)),
    ...ready.map(({ uid, key }) => ({ uid, key }))]
  if (JSON.stringify(index) !== JSON.stringify(nextIndex)) {
    try { writeCloudIndex(nextIndex) }
    catch { return { removed, failed: failed + ready.length } }
  }
  for (const entry of ready) {
    const canonicalRaw = Keychain.get(entry.key, cloudOptions)
    if (canonicalRaw !== entry.raw) { failed++; continue }
    for (const item of entry.obsolete) {
      const options = keychainOptions(item.sync)
      if (Keychain.get(item.key, options) !== item.raw) { failed++; continue }
      if (Keychain.remove(item.key, options) && !Keychain.contains(item.key, options)) removed++
      else failed++
    }
  }
  return { removed, failed }
}

function credentialEntry(uid: string): { key: string; raw: string; value: Credential } | null {
  const nickname = accounts().find(item => item.uid === uid)?.nickname ?? uid
  const read = (key: string, synchronizable: boolean) => {
    const raw = Keychain.get(key, keychainOptions(synchronizable))
    const value = parsedCredential(raw)
    return value?.uid === uid ? { key, raw: raw!, value } : null
  }
  const active = credentialSyncEnabled()
  let best: { key: string; raw: string; value: Credential } | null = null
  for (const synchronizable of [active, !active]) {
    for (const key of [synchronizable ? cloudSecretKey(uid, nickname) : secretKey(uid, nickname), SECRET + uid, ...secretKeys(uid, synchronizable)]) {
      const found = read(key, synchronizable)
      if (found && (!best || newerCredential(found.value, best.value))) best = found
    }
  }
  return best
}

export function credential(uid: string): Credential | null { return credentialEntry(uid)?.value ?? null }

export function saveCredential(value: Credential) {
  if (!/^[\w-]{1,64}$/.test(value.uid)) throw new Error("账号 UID 无效")
  const synchronizable = credentialSyncEnabled()
  const key = synchronizable ? cloudSecretKey(value.uid, value.nickname) : secretKey(value.uid, value.nickname)
  const options = keychainOptions(synchronizable)
  const previous = Keychain.get(key, options)
  const oldKeys = secretKeys(value.uid, synchronizable)
  const oldAccounts = accounts()
  const current = credential(value.uid)
  const existing = oldAccounts.find(item => item.uid === value.uid)
  const sameBillingAccount = existing?.site === value.site && existing.enterpriseId === value.enterpriseId
  const receivedAvatar = normalizeAvatarUrl(value.avatarUrl)
  const avatarUrl = receivedAvatar ?? (sameBillingAccount ? existing.avatarUrl : undefined)
  // A reauthorization or import can omit the refresh token; keep the readable one rather than
  // turning a renewable sign-in into one that needs a new login every time the access token lapses.
  const refreshToken = value.refreshToken || current?.refreshToken || ""
  const domain = value.domain || (sameBillingAccount ? current?.domain : "") || ""
  const raw = JSON.stringify({ ...value, refreshToken, domain, avatarUrl, savedAt: Math.max(Date.now(), (current?.savedAt ?? 0) + 1) })
  if (!parsedCredential(raw)) throw new Error("登录凭据格式异常")
  if (!Keychain.set(key, raw, keychainWriteOptions(synchronizable))) throw new Error("凭据保存失败")
  if (Keychain.get(key, options) !== raw) {
    if (previous === null) Keychain.remove(key, options)
    else Keychain.set(key, previous, keychainWriteOptions(synchronizable))
    throw new Error("凭据保存后无法读取")
  }
  const updated = { ...(sameBillingAccount ? existing : undefined), uid: value.uid, nickname: value.nickname, site: value.site,
    ...(receivedAvatar ? { avatarUrl, avatarCheckedAt: Date.now() } : {}), enterpriseId: value.enterpriseId,
    enabled: existing ? existing.enabled : globalAccountEnabled(), error: undefined }
  const next = existing ? oldAccounts.map(item => item.uid === value.uid ? updated : item) : [...oldAccounts, updated]
  try {
    if (!Storage.set(ACCOUNTS, next)) throw new Error("账号列表保存失败")
  } catch (error) {
    const restored = previous === null ? Keychain.remove(key, options) : Keychain.set(key, previous, keychainWriteOptions(synchronizable))
    if (!restored) throw new Error("账号列表保存失败，且凭据回滚失败")
    throw error
  }
  if (synchronizable) {
    try {
      const index = cloudIndex()
      if (index.find(item => item.uid === value.uid)?.key !== key)
        writeCloudIndex([...index.filter(item => item.uid !== value.uid), { uid: value.uid, key }])
    }
    catch (error) {
      let metadataRestored = false
      try { metadataRestored = Storage.set(ACCOUNTS, oldAccounts) }
      catch { /* Keep the verified credential if metadata could not be restored. */ }
      if (!metadataRestored) {
        bumpCredentialVersion(value.uid)
        notifyStore()
        throw new Error("iCloud 索引保存失败，账号凭据已保留")
      }
      const restored = previous === null ? Keychain.remove(key, options) : Keychain.set(key, previous, keychainWriteOptions(true))
      if (!restored) throw new Error("iCloud 索引保存失败，且凭据回滚失败")
      throw error
    }
    try { reconcileSyncedCredentials(value.uid) }
    catch { console.warn("旧本机凭据暂未清理") }
  }
  bumpCredentialVersion(value.uid)
  if (!synchronizable) for (const oldKey of oldKeys) if (oldKey !== key) Keychain.remove(oldKey, options)
  notifyStore()
}

export async function setCredentialSyncEnabled(
  enabled: boolean,
  onProgress?: (completed: number, total: number, phase: string) => void,
): Promise<number> {
  if (enabled === credentialSyncEnabled()) return enabled ? restoreSyncedAccounts() : 0
  const currentAccounts = accounts()
  const total = currentAccounts.length + 2
  let completed = 0
  const progress = (phase: string) => onProgress?.(completed, total, phase)
  progress(enabled ? "正在检查登录凭据" : "正在保留本机凭据")
  await new Promise<void>(resolve => setTimeout(resolve, 80))
  if (!enabled) {
    if (!Storage.set(CREDENTIAL_SYNC, false)) throw new Error("iCloud 同步设置保存失败")
    Storage.remove(CREDENTIAL_CLEANUP)
    for (const account of currentAccounts) {
      try {
        const value = credential(account.uid)
        if (value) {
          const key = secretKey(value.uid, value.nickname)
          const raw = JSON.stringify(value)
          if (!Keychain.set(key, raw, keychainWriteOptions(false)) || Keychain.get(key, keychainOptions(false)) !== raw)
            console.warn("本机凭据副本暂未写入；原凭据已保留")
        }
      } catch { console.warn("本机凭据副本暂未写入；原凭据已保留") }
      completed++
      progress(`已检查 ${account.nickname}`)
      await new Promise<void>(resolve => setTimeout(resolve, 0))
    }
    completed = total
    progress("已关闭同步，原凭据已保留")
    notifyStore()
    return 0
  }

  const written: { key: string; previous: string | null }[] = []
  const index = cloudIndex()
  const entries: CloudIndexEntry[] = []
  const previousIndex = Keychain.get(CLOUD_INDEX, keychainOptions(true))
  let indexWritten = false
  try {
    for (const account of currentAccounts) {
      const value = credential(account.uid)
      if (!value) throw new Error(`账号「${account.nickname}」的登录凭据不可读取；请先重新登录`)
      const key = cloudSecretKey(value.uid, value.nickname)
      const raw = JSON.stringify(value)
      const previous = Keychain.get(key, keychainOptions(true))
      if (previous !== raw) {
        if (!Keychain.set(key, raw, keychainWriteOptions(true))) throw new Error(`可同步凭据写入失败：${account.nickname}`)
        written.push({ key, previous })
        if (Keychain.get(key, keychainOptions(true)) !== raw) throw new Error(`可同步凭据回读失败：${account.nickname}`)
      }
      entries.push({ uid: value.uid, key })
      completed++
      progress(`已写入 ${account.nickname}`)
      await new Promise<void>(resolve => setTimeout(resolve, 0))
    }
    if (entries.length) {
      writeCloudIndex([...index.filter(item => !entries.some(entry => entry.uid === item.uid)), ...entries])
      indexWritten = true
    }
    completed++
    progress("已检查同步账号索引")
    if (!Storage.set(CREDENTIAL_SYNC, true)) throw new Error("iCloud 同步设置保存失败")
  } catch (error) {
    if (indexWritten) {
      if (previousIndex === null) Keychain.remove(CLOUD_INDEX, keychainOptions(true))
      else Keychain.set(CLOUD_INDEX, previousIndex, keychainWriteOptions(true))
    }
    for (const item of written) {
      if (item.previous === null) Keychain.remove(item.key, keychainOptions(true))
      else Keychain.set(item.key, item.previous, keychainWriteOptions(true))
    }
    throw error
  }
  let added = 0
  try { added = restoreSyncedAccounts() }
  catch (error) {
    if (!Storage.set(CREDENTIAL_SYNC, false)) throw new Error("iCloud 账号恢复失败，且同步设置回滚失败")
    throw error
  }
  try {
    const cleanup = reconcileSyncedCredentials()
    if (cleanup.failed) console.warn(`${cleanup.failed} 条旧凭据暂未清理`)
  } catch { console.warn("旧本机凭据暂未清理") }
  completed = total
  progress("同步凭据已写入，旧本机凭据已检查")
  notifyStore()
  return added
}

export function migrateCredentialKeys(): { migrated: number; failed: number } {
  if (credentialSyncEnabled()) return { migrated: 0, failed: 0 }
  Storage.remove(CREDENTIAL_CLEANUP)
  let migrated = 0, failed = 0
  const options = keychainOptions(false)
  const keys = new Set(accountKeyCandidates(false))
  const entries = new Map<string, { key: string; raw: string; value: Credential }[]>()
  for (const key of keys) {
    const raw = Keychain.get(key, options)
    const value = parsedCredential(raw)
    if (!value || !key.startsWith(SECRET) || !isAccountKey(key, value.uid)) continue
    entries.set(value.uid, [...(entries.get(value.uid) ?? []), { key, raw: raw!, value }])
  }
  for (const [uid, items] of entries) {
    const account = accounts().find(item => item.uid === uid)
    const source = items.reduce((best, item) => newerCredential(item.value, best.value) ? item : best)
    const desired = secretKey(uid, account?.nickname || source.value.nickname)
    if (!account) {
      try { saveCredential(source.value) } catch { failed++; continue }
    } else if (source.key !== desired &&
      (!Keychain.set(desired, source.raw, keychainWriteOptions(false)) || Keychain.get(desired, options) !== source.raw)) { failed++; continue }
    for (const item of items) {
      if (item.key === desired) continue
      if (!Keychain.contains(item.key, options)) { migrated++; continue }
      if (Keychain.remove(item.key, options) && !Keychain.contains(item.key, options)) migrated++
      else failed++
    }
  }
  return { migrated, failed }
}

const validCredits = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && (value >= 0 || value === -1)
const chinaDateAt = (at: number) => new Date(at + 8 * 3_600_000).toISOString().slice(0, 10)

export function updateAccount(uid: string, change: Partial<Account>) {
  const next = accounts().map(item => {
    if (item.uid !== uid) return item
    const updated = { ...item, ...change }
    const at = change.updatedAt
    if (!validCredits(change.credits) || typeof at !== "number" || !Number.isFinite(new Date(at + 8 * 3_600_000).getTime())) return updated
    const day = chinaDateAt(at)
    const firstDay = chinaDateAt(at - 6 * 86_400_000)
    const history = Array.isArray(item.balanceHistory) ? [...item.balanceHistory] : []
    // Older accounts already have a timestamp for their most recent observed balance.
    if (!history.length && validCredits(item.credits) && typeof item.updatedAt === "number"
      && item.updatedAt < at && Number.isFinite(new Date(item.updatedAt + 8 * 3_600_000).getTime())) {
      history.push({ day: chinaDateAt(item.updatedAt), at: item.updatedAt, credits: item.credits })
    }
    const retained = history.filter(point => point?.day >= firstDay && point.day <= chinaDateAt(at))
    const sameDay = retained.find(point => point.day === day)
    if (sameDay && sameDay.at > at) {
      updated.balanceHistory = retained
      return updated
    }
    updated.balanceHistory = [...retained.filter(point => point.day !== day), { day, at, credits: change.credits }]
      .sort((left, right) => left.day.localeCompare(right.day))
    return updated
  })
  if (!Storage.set(ACCOUNTS, next)) throw new Error("账号状态保存失败")
  notifyStore()
}

export function setAccountHttpEnabled(uid: string, enabled: boolean): void {
  const current = accounts()
  if (!current.some(item => item.uid === uid)) throw new Error("账号已移除")
  if (!Storage.set(ACCOUNTS, current.map(item => item.uid === uid ? { ...item, enabled } : item))) throw new Error("账号授权保存失败")
  notifyStore()
}

export function reorderAccounts(uids: string[]): void {
  const current = accounts()
  const byUid = new Map(current.map(item => [item.uid, item]))
  if (uids.length !== current.length || byUid.size !== current.length || new Set(uids).size !== uids.length || uids.some(uid => !byUid.has(uid)))
    throw new Error("账号列表已变化，请重新排序")
  if (!Storage.set(ACCOUNTS, uids.map(uid => byUid.get(uid)!))) throw new Error("账号顺序保存失败")
  notifyStore()
}

export function removeAccount(uid: string) {
  const modes = [false, true]
  const oldAccounts = accounts()
  const previous = modes.flatMap(sync => secretKeys(uid, sync).map(key => ({ key, sync, raw: Keychain.get(key, keychainOptions(sync)) })))
    .filter(entry => entry.raw !== null || Keychain.contains(entry.key, keychainOptions(entry.sync)))
  if (previous.some(entry => entry.raw === null)) throw new Error("账号凭据暂不可读取，请解锁设备后再移除")
  const index = cloudIndex()
  let accountsWritten = false
  try {
    for (const { key, sync } of previous) {
      if (!Keychain.remove(key, keychainOptions(sync))) throw new Error("凭据删除失败")
    }
    if (!Storage.set(ACCOUNTS, oldAccounts.filter(item => item.uid !== uid))) throw new Error("账号列表保存失败")
    accountsWritten = true
    if (index.some(item => item.uid === uid)) writeCloudIndex(index.filter(item => item.uid !== uid))
  } catch (error) {
    let restored = true
    for (const { key, sync, raw } of previous) {
      try {
        if (raw !== null && Keychain.get(key, keychainOptions(sync)) !== raw && !Keychain.set(key, raw, keychainWriteOptions(sync))) restored = false
      } catch { restored = false }
    }
    try { if (accountsWritten && !Storage.set(ACCOUNTS, oldAccounts)) restored = false }
    catch { restored = false }
    if (!restored) throw new Error("账号移除失败，且回滚未全部完成")
    throw error
  }
  bumpCredentialVersion(uid)
  try { Storage.set(MODEL_LOCKS, modelLocks().filter(item => item.uid !== uid)) }
  catch { console.warn("清理已删除账号的模型锁失败") }
  notifyStore()
}

const REQUEST_HISTORY_LIMIT = 1000
const REQUEST_KEEP_DAYS = 7
const validRequest = (entry: RequestRecord): boolean =>
  !!entry && Number.isFinite(entry.at) && entry.at >= 0 && typeof entry.model === "string" && !!entry.model.trim()

/** Day/model totals that survive the rolling request-detail window. */
export function usageArchive(): UsageArchive {
  return validArchive(Storage.get<unknown>(USAGE_ARCHIVE))
}

export function records(): RequestRecord[] {
  const stored = Storage.get<RequestRecord[]>(RECORDS)
  if (!Array.isArray(stored)) return []
  const throughAt = usageArchive().throughAt
  return stored.filter(entry => validRequest(entry) && (!throughAt || entry.at >= throughAt))
}

/** Called on launch so older details are archived even before the next request arrives. */
export function compactUsageHistory() {
  try {
    const stored = Storage.get<RequestRecord[]>(RECORDS)
    if (!Array.isArray(stored)) return
    const previous = stored.filter(validRequest)
    const compacted = compactUsage(previous, usageArchive(), REQUEST_HISTORY_LIMIT, REQUEST_KEEP_DAYS)
    if (!compacted.changed) {
      if (compacted.kept.length !== previous.length && Storage.set(RECORDS, compacted.kept)) notifyStore()
      return
    }
    if (!Storage.set(USAGE_ARCHIVE, compacted.archive)) throw new Error("用量归档写入失败")
    if (!Storage.set(RECORDS, compacted.kept)) throw new Error("请求明细写入失败")
    notifyStore()
  } catch (error) { console.warn("无法压缩请求记录", error) }
}

export function recordRequest(entry: RequestRecord) {
  try {
    const stored = Storage.get<RequestRecord[]>(RECORDS)
    if (stored != null && !Array.isArray(stored)) throw new Error("已有请求记录格式异常")
    // Keep the existing payload intact until a replacement is successfully saved.
    const previous = stored?.filter(validRequest) ?? []
    const next = [...previous, entry].filter(validRequest)
    let kept = next
    try {
      const compacted = compactUsage(next, usageArchive(), REQUEST_HISTORY_LIMIT, REQUEST_KEEP_DAYS)
      if (compacted.changed && !Storage.set(USAGE_ARCHIVE, compacted.archive)) throw new Error("用量归档写入失败")
      kept = compacted.kept
    } catch (error) {
      // A failed archive must not drop the new attempt; records() ignores anything the archive already covers.
      console.warn("无法归档请求记录", error)
    }
    if (!Storage.set(RECORDS, kept)) throw new Error("请求记录写入失败")
    notifyStore()
  } catch (error) {
    // Analytics must not turn a completed upstream request into a failed reply.
    console.warn("无法保存请求记录", error)
  }
}

export function serviceEnabled(): boolean { return Storage.get<boolean>(SERVICE) === true }
export function setServiceEnabled(enabled: boolean) {
  if (!Storage.set(SERVICE, enabled)) throw new Error("服务设置保存失败")
}

export function accountRotationEnabled(): boolean { return Storage.get<boolean>(ACCOUNT_ROTATION) !== false }
export function setAccountRotationEnabled(enabled: boolean) {
  if (!Storage.set(ACCOUNT_ROTATION, enabled)) throw new Error("账号轮询设置保存失败")
}
export function fixedAccountUid(): string { return Storage.get<string>(FIXED_ACCOUNT) ?? "" }
export function setFixedAccountUid(uid: string) {
  if (!accounts().some(account => account.uid === uid)) throw new Error("请选择已有账号")
  if (!Storage.set(FIXED_ACCOUNT, uid)) throw new Error("固定账号设置保存失败")
}

export const catalogAccountKey = (items = accounts()) => JSON.stringify(items.map(item => [item.uid, item.site, item.enterpriseId]).sort((a, b) => a[0].localeCompare(b[0])))

export function modelCatalog(): ModelEntry[] {
  const stored = Storage.get<ModelEntry[]>(CATALOG)
  if (!Array.isArray(stored)) return []
  return stored.filter(item => (item?.realm === "cn" || item?.realm === "global") && typeof item.id === "string"
    && !!item.id.trim() && Array.isArray(item.uids)).map(item => ({
    ...item, name: typeof item.name === "string" && item.name.trim() ? item.name : item.id,
    uids: item.uids.filter(uid => typeof uid === "string"),
  }))
}

export function modelCatalogNeedsRefresh(): boolean {
  return !!accounts().length && (!modelCatalog().length || Storage.get<string>(CATALOG_ACCOUNTS) !== catalogAccountKey())
}

export function modelLocks(): ModelLock[] {
  const now = Date.now()
  const uids = new Set(accounts().map(item => item.uid))
  const stored = Storage.get<ModelLock[]>(MODEL_LOCKS)
  return Array.isArray(stored) ? stored.filter(item => item && uids.has(item.uid) && typeof item.model === "string" && Number.isFinite(item.until) && item.until > now) : []
}

export function setModelLock(uid: string, model: string, until: number, reason: string, estimated: boolean) {
  const next = modelLocks().filter(item => item.uid !== uid || item.model !== model)
  next.push({ uid, model, until, reason: reason.slice(0, 180), estimated })
  try {
    if (!Storage.set(MODEL_LOCKS, next)) throw new Error("模型限流状态写入失败")
    notifyStore()
  } catch (error) { console.warn("无法保存模型限流状态", error) }
}

export function saveModelCatalog(entries: ModelEntry[], source = accounts()) {
  const clean = [...new Map(entries
    .filter(item => typeof item?.id === "string" && /^[A-Za-z0-9._-]+$/.test(item.id) && (item.realm === "cn" || item.realm === "global") && Array.isArray(item.uids))
    .map(item => [`${item.realm}:${item.id}`, { id: item.id, name: String(item.name || item.id), realm: item.realm, uids: [...new Set(item.uids)] }]))
    .values()]
  if (!clean.length) throw new Error("上游未返回有效模型")
  if (!Storage.set(CATALOG, clean)) throw new Error("模型目录保存失败")
  if (!Storage.set(CATALOG_ACCOUNTS, catalogAccountKey(source))) throw new Error("模型目录来源保存失败")
  notifyStore()
}

export function modelIds(onlyUid?: string): string[] {
  const catalog = modelCatalog()
  const active = new Set(accounts().filter(item => item.enabled !== false && (onlyUid === undefined || item.uid === onlyUid)).map(item => `${item.uid}:${item.site === "cn" ? "cn" : "global"}`))
  return catalog.filter(item => item.uids.some(uid => active.has(`${uid}:${item.realm}`))).map(item => `${item.realm}:${item.id}`)
}

export function listenPort(): number { return Storage.get<number>(PORT) ?? 8787 }

export function setListenPort(value: number) {
  if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error("端口必须是 1-65535 的整数")
  if (!Storage.set(PORT, value)) throw new Error("端口保存失败")
}

export function addressHost(fallback: string): string { return Storage.get<string>(HOST)?.trim() || fallback }

export function setAddressHost(value: string) {
  if (value.trim() && !/^[A-Za-z0-9.-]+$/.test(value.trim())) throw new Error("地址只能填写主机名或 IPv4 地址")
  if (!Storage.set(HOST, value.trim())) throw new Error("地址保存失败")
}
