import { timeOrderedId } from "./upstream"

type ChatInput = { messages: unknown[]; [key: string]: unknown }
export type ChatSession = { routeKey: string; cacheSource: string }

const bindings = new Map<string, { uid: string; touchedAt: number }>()
const conversationIds = new Map<string, { id: string; touchedAt: number }>()
const cacheKeys = new Map<string, { key: string; touchedAt: number }>()
const SESSION_TTL = 30 * 60_000
const MAX_BINDINGS = 512
const utf8Encoder = new TextEncoder()

const textField = (value: unknown) => typeof value === "string" ? value.trim() : ""
const objectField = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}

const SIGNATURE_CAP = 4096
const SIGNATURE_HEAD = 2560
const SIGNATURE_TAIL = 1024
const digestHexCache = new Map<string, string>()
const MAX_DIGEST_CACHE = 256

function boundedText(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length <= SIGNATURE_CAP) return trimmed
  return `${trimmed.slice(0, SIGNATURE_HEAD)}\0${trimmed.length}\0${trimmed.slice(-SIGNATURE_TAIL)}`
}

function contentSignature(content: unknown): string {
  if (typeof content === "string") return boundedText(content)
  if (!Array.isArray(content)) return ""
  let head = "", tail = "", totalLen = 0
  for (const part of content) {
    const value = objectField(part)
    const type = textField(value.type)
    const chunk = !type || type === "text" ? String(value.text ?? "") : `\n[${type}]\n`
    totalLen += chunk.length
    if (head.length < SIGNATURE_HEAD) head += chunk.slice(0, SIGNATURE_HEAD - head.length)
    tail = (tail + chunk).slice(-SIGNATURE_TAIL)
  }
  if (totalLen <= SIGNATURE_CAP) {
    return content.map(part => {
      const value = objectField(part)
      const type = textField(value.type)
      return !type || type === "text" ? String(value.text ?? "") : `\n[${type}]\n`
    }).join("").trim()
  }
  return `${head.trimStart()}\0${totalLen}\0${tail.trimEnd()}`
}

async function digest(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", utf8Encoder.encode(value)))
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("")
}

async function cachedDigestHex16(value: string): Promise<string> {
  const hit = digestHexCache.get(value)
  if (hit !== undefined) {
    digestHexCache.delete(value)
    digestHexCache.set(value, hit)
    return hit
  }
  const computed = hex((await digest(value)).subarray(0, 16))
  if (digestHexCache.size >= MAX_DIGEST_CACHE) digestHexCache.delete(digestHexCache.keys().next().value!)
  digestHexCache.set(value, computed)
  return computed
}

function uuid(bytes: Uint8Array): string {
  const value = hex(bytes)
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20, 32)}`
}

export async function chatSession(request: ChatInput): Promise<ChatSession> {
  const meta = objectField(request.metadata)
  const declaredId = textField(meta.conversation_id) || textField(meta.conversationId) ||
    textField(request.conversation_id) || textField(request.conversationId)
  const explicit = declaredId || textField(request.prompt_cache_key)
  const namespace = textField(meta.user_id) || textField(request.user_id)
  if (explicit) {
    const named = `e:${await cachedDigestHex16(`${namespace}\0${boundedText(explicit)}`)}`
    return { routeKey: named, cacheSource: named }
  }
  let system = "", firstUser = ""
  for (const raw of request.messages) {
    const message = objectField(raw)
    const role = textField(message.role)
    if (!system && (role === "system" || role === "developer")) system = contentSignature(message.content)
    if (!firstUser && role === "user") firstUser = contentSignature(message.content)
    if (system && firstUser) break
  }
  const derived = firstUser ? `d:${await cachedDigestHex16(`${system}\0${firstUser}`)}` : ""
  return {
    routeKey: namespace ? "" : derived,
    cacheSource: derived,
  }
}

export function boundAccount(key: string): string {
  const entry = bindings.get(key)
  if (!entry) return ""
  if (Date.now() - entry.touchedAt > SESSION_TTL) { bindings.delete(key); return "" }
  entry.touchedAt = Date.now()
  bindings.delete(key); bindings.set(key, entry)
  return entry.uid
}

export function bindAccount(key: string, uid: string): void {
  if (!key) return
  if (bindings.size >= MAX_BINDINGS) {
    for (const [oldKey, entry] of bindings) if (Date.now() - entry.touchedAt > SESSION_TTL) bindings.delete(oldKey)
    if (bindings.size >= MAX_BINDINGS) bindings.delete(bindings.keys().next().value!)
  }
  bindings.set(key, { uid, touchedAt: Date.now() })
}

export function unbindAccount(key: string, uid: string): void {
  if (bindings.get(key)?.uid === uid) bindings.delete(key)
}

export async function generatedCacheKey(uid: string, source: string): Promise<string> {
  const cacheId = `${uid}\0${source}`
  const now = Date.now()
  const existing = cacheKeys.get(cacheId)
  if (existing && now - existing.touchedAt < SESSION_TTL) {
    existing.touchedAt = now
    cacheKeys.delete(cacheId); cacheKeys.set(cacheId, existing)
    return existing.key
  }
  const bytes = (await digest(`${cacheId}\0cache`)).slice(0, 16)
  bytes[6] = bytes[6] & 15 | 64
  bytes[8] = bytes[8] & 63 | 128
  const key = uuid(bytes)
  if (cacheKeys.size >= MAX_BINDINGS) {
    for (const [oldKey, entry] of cacheKeys) if (now - entry.touchedAt >= SESSION_TTL) cacheKeys.delete(oldKey)
    if (cacheKeys.size >= MAX_BINDINGS) cacheKeys.delete(cacheKeys.keys().next().value!)
  }
  cacheKeys.set(cacheId, { key, touchedAt: now })
  return key
}

export function generatedConversationId(uid: string, source: string): string {
  const key = `${uid}\0${source}`
  const now = Date.now()
  const existing = conversationIds.get(key)
  if (existing && now - existing.touchedAt < SESSION_TTL) {
    existing.touchedAt = now
    conversationIds.delete(key); conversationIds.set(key, existing)
    return existing.id
  }
  if (conversationIds.size >= MAX_BINDINGS) {
    for (const [oldKey, entry] of conversationIds) if (now - entry.touchedAt >= SESSION_TTL) conversationIds.delete(oldKey)
    if (conversationIds.size >= MAX_BINDINGS) conversationIds.delete(conversationIds.keys().next().value!)
  }
  const id = timeOrderedId()
  conversationIds.set(key, { id, touchedAt: now })
  return id
}
