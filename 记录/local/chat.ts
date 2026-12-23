import { AbortController, fetch, type AbortSignal, type Response } from "scripting"
import { StringDecoder } from "node:string_decoder"
import {
  accountCredentialVersion, accountRotationEnabled, accounts, fixedAccountUid, modelCatalog, modelCatalogNeedsRefresh, modelLocks,
  patchRequestCredits, recordRequest, setModelLock, updateAccount, type Credential, type ModelEntry,
} from "./store"
import { accountBase, chatHeaders, freshCredential, refreshAccountModels, refreshModelCatalog, timeOrderedId } from "./upstream"
import { prepareReasoning } from "./reasoning"
import {
  freshRaccoonCredential, parseRaccoonRiskCode, prepareRaccoonChatBody,
  raccoonBalance, raccoonChatPost, type RaccoonWireResponse,
} from "./raccoon"
import { bindAccount, boundAccount, chatSession, generatedCacheKey, generatedConversationId, unbindAccount, type ChatSession } from "./chatRouting"
import {
  chatIO, ChatTransportError, ChatUpstreamError, ClientClosedError,
  canSwitchAfterRejection, isTransientPreStreamError, parseRetryAfterMs, sleepWithSignal,
} from "./chatErrors"
import { cacheHitTokens, count, creditCount, extractCredits, finalizeUsage, mergeUsage, type Usage } from "./usage"
export { ChatUpstreamError } from "./chatErrors"

export type ChatRequest = { model: string; messages: unknown[]; stream?: boolean; [key: string]: unknown }
type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } }
export type StreamSink = (event: Record<string, unknown>) => Promise<void>
export type StreamBatchSink = (events: readonly Record<string, unknown>[]) => Promise<void>

function modelLimit(detail: string): { until: number; reason: string; estimated: boolean } | null {
  const code = detail.match(/"code"\s*:\s*"?(6004|14003|6000)"?/i)?.[1]
  if (!code || code === "6000" && !detail.includes("切换其他模型")) return null
  const reason = (() => { try { const body = JSON.parse(detail); return String(body.msg || body.message || body.error?.message || detail) } catch { return detail } })()
  const time = detail.match(/(?:将在\s*|reset at\s*)(\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d)(?:\s*UTC\+8)?/i)?.[1]
  const parsed = time ? Date.parse(time.replace(" ", "T") + "+08:00") : NaN
  const estimated = !Number.isFinite(parsed) || parsed <= Date.now()
  return { until: estimated ? Date.now() + (code === "14003" ? 60_000 : 600_000) : parsed, reason, estimated }
}

type SSEAggregate = {
  id: string
  model: string
  created: number
  content: string
  reasoning: string
  finishReason: string
  usage: Usage | undefined
  credits: number | undefined
  sawChoice: boolean
  sawDone: boolean
  sawFinish: boolean
  tools: Map<number, ToolCall>
}

function newAggregate(requestedModel: string): SSEAggregate {
  return {
    id: "", model: requestedModel, created: Math.floor(Date.now() / 1000), content: "", reasoning: "",
    finishReason: "stop", usage: undefined, credits: undefined, sawChoice: false, sawDone: false, sawFinish: false, tools: new Map(),
  }
}

function effectiveUsage(state: SSEAggregate): Usage | undefined {
  if (!state.usage && state.credits === undefined) return undefined
  if (state.credits !== undefined && creditCount(state.usage?.credit) === undefined) {
    return { ...(state.usage ?? {}), credit: state.credits }
  }
  return state.usage
}

function addSSEEvent(state: SSEAggregate, event: any, accumulateBody = true): void {
  state.usage = mergeUsage(state.usage, event.usage)
  const credits = extractCredits(event.usage, event)
  if (credits !== undefined) state.credits = credits
  const riskCode = parseRaccoonRiskCode(event)
  if (riskCode === 200109) {
    throw new ChatUpstreamError("Codebuddy账号触发上游风控冷却（200109），请暂停请求等待解除或切换其他账号", JSON.stringify(event), 429, false, 30 * 60_000)
  }
  if (riskCode === 200108) {
    throw new ChatUpstreamError("Codebuddy账号已被上游限制模型调用（200108），请在官方客户端反馈解除", JSON.stringify(event), 403, false, 60 * 60_000)
  }
  const statusCode = event.status && typeof event.status === "object" ? (event.status as Record<string, unknown>).code : undefined
  if (event.error || event.code && event.code !== 0 || statusCode !== undefined && statusCode !== 0 && statusCode !== "0")
    throw new ChatUpstreamError(String(event.error?.message || event.error || event.message || event.msg || "上游生成失败"), JSON.stringify(event))
  if (typeof event.id === "string" && !state.id) state.id = event.id
  if (typeof event.model === "string") state.model = event.model
  if (Number.isFinite(event.created)) state.created = event.created
  const choice = event.choices?.[0]
  if (!choice) return
  state.sawChoice = true
  if (typeof choice.finish_reason === "string" && choice.finish_reason) {
    state.finishReason = choice.finish_reason
    state.sawFinish = true
  }
  if (!accumulateBody) return
  const delta = choice.delta || choice.message
  if (!delta) return
  if (typeof delta.content === "string") state.content += delta.content
  if (typeof delta.reasoning_content === "string") state.reasoning += delta.reasoning_content
  for (const part of delta.tool_calls ?? []) {
    const index = Number.isInteger(part.index) ? part.index : 0
    const current = state.tools.get(index) ?? { id: part.id || `call_${index}`, type: "function", function: { name: "", arguments: "" } }
    if (part.id) current.id = part.id
    if (part.function?.name) current.function.name += part.function.name
    if (part.function?.arguments) current.function.arguments += part.function.arguments
    state.tools.set(index, current)
  }
}

function aggregateResult(state: SSEAggregate, includeChoices = true): Record<string, unknown> {
  if (!state.sawChoice || !state.sawDone && !state.sawFinish) throw new ChatUpstreamError("上游响应不完整")
  const usage = effectiveUsage(state)
  if (!includeChoices) {
    const summary: Record<string, unknown> = {
      id: state.id || `chatcmpl-${Date.now()}`, object: "chat.completion", created: state.created, model: state.model,
      choices: [],
    }
    if (usage) summary.usage = finalizeUsage(usage)
    return summary
  }
  const message: Record<string, unknown> = { role: "assistant", content: state.content }
  if (state.reasoning) message.reasoning_content = state.reasoning
  if (state.tools.size) {
    const calls = [...state.tools.entries()].sort(([a], [b]) => a - b).map(([, call]) => call)
    message.tool_calls = calls
  }
  const result: Record<string, unknown> = {
    id: state.id || `chatcmpl-${Date.now()}`, object: "chat.completion", created: state.created, model: state.model,
    choices: [{ index: 0, message, finish_reason: state.finishReason }],
  }
  if (usage) result.usage = finalizeUsage(usage)
  return result
}

export function aggregateSSE(frames: string, requestedModel: string): Record<string, unknown> {
  const state = newAggregate(requestedModel)
  for (const line of frames.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue
    const payload = line.slice(5).trim()
    if (payload === "[DONE]") { state.sawDone = true; break }
    let event: any
    try { event = JSON.parse(payload) } catch { throw new ChatUpstreamError("上游事件流格式错误") }
    addSSEEvent(state, event)
  }
  return aggregateResult(state)
}

const coolUntil = new Map<string, number>()
const coolCredVersion = new Map<string, number>()
const rateLimitStreak = new Map<string, number>()

function setCooldown(uid: string, until: number) {
  coolUntil.set(uid, until)
  coolCredVersion.set(uid, accountCredentialVersion(uid) ?? 0)
}

function activeCooldownUntil(uid: string, now: number): number {
  const until = coolUntil.get(uid) ?? 0
  if (until <= now) {
    if (until) { coolUntil.delete(uid); coolCredVersion.delete(uid) }
    return 0
  }
  const currentVersion = accountCredentialVersion(uid) ?? 0
  if (coolCredVersion.get(uid) !== currentVersion) {
    coolUntil.delete(uid)
    coolCredVersion.delete(uid)
    rateLimitStreak.delete(uid)
    return 0
  }
  return until
}
const exhaustedUntil = new Map<string, { until: number; at: number }>()
const lastPicked = new Map<string, string>()
const MAX_LAST_PICKED = 128

function pruneExpiredMaps(now: number) {
  if (coolUntil.size > 32) {
    for (const [k, until] of coolUntil) if (until <= now) { coolUntil.delete(k); rateLimitStreak.delete(k) }
  }
  if (exhaustedUntil.size > 32) {
    for (const [k, v] of exhaustedUntil) if (v.until <= now) exhaustedUntil.delete(k)
  }
  if (raccoonPace.size > 32) {
    for (const [k, until] of raccoonPace) if (until <= now) raccoonPace.delete(k)
  }
}

// Per-account jittered pacing for CodeBuddy (raccoon) matching official client cadence (420–660 ms).
const RACCOON_MIN_INTERVAL_MS = 420
const RACCOON_JITTER_MS = 240
const raccoonPace = new Map<string, number>()
async function paceRaccoonRequest(uid: string, signal?: AbortSignal): Promise<void> {
  const now = Date.now()
  pruneExpiredMaps(now)
  const nextAt = Math.max(now, raccoonPace.get(uid) ?? 0)
  const step = RACCOON_MIN_INTERVAL_MS + Math.floor(Math.random() * RACCOON_JITTER_MS)
  raccoonPace.set(uid, nextAt + step)
  const waitMs = nextAt - now
  if (waitMs > 0) await sleepWithSignal(waitMs, signal)
}

function parseMaxTokensRange(raw: string): { lo: number; hi: number } | undefined {
  const match = /max_tokens[^\[\]]{0,40}\[\s*(\d+)\s*,\s*(\d+)\s*\]/i.exec(raw)
  if (!match) return undefined
  const lo = Number(match[1]), hi = Number(match[2])
  return Number.isFinite(lo) && Number.isFinite(hi) && hi > 0 ? { lo, hi } : undefined
}

function isRaccoonGateway5xx(status: number): boolean {
  return status === 502 || status === 503 || status === 504 || status === 520 || status === 524
}

const sseEncoder = new TextEncoder()

function syntheticSSEFromCompletion(rawJson: string): RaccoonWireResponse {
  let parsed: Record<string, unknown>
  try {
    const value = JSON.parse(rawJson)
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid")
    parsed = value as Record<string, unknown>
  } catch {
    throw new ChatUpstreamError("Codebuddy上游返回非 JSON 响应", rawJson, 502, true)
  }
  const risk = parseRaccoonRiskCode(parsed)
  if (risk === 200109) {
    throw new ChatUpstreamError("Codebuddy账号触发上游风控冷却（200109），请暂停请求等待解除或切换其他账号", rawJson, 429, true, 30 * 60_000)
  }
  if (risk === 200108) {
    throw new ChatUpstreamError("Codebuddy账号已被上游限制模型调用（200108），请在官方客户端反馈解除", rawJson, 403, true, 60 * 60_000)
  }
  if (parsed.code !== undefined && parsed.code !== 0 && parsed.code !== "0") {
    throw new ChatUpstreamError("Codebuddy上游返回业务错误", rawJson, 502, true)
  }
  const choice = Array.isArray(parsed.choices) && parsed.choices[0] && typeof parsed.choices[0] === "object"
    ? parsed.choices[0] as Record<string, unknown> : null
  if (!choice || !choice.message || typeof choice.message !== "object") {
    throw new ChatUpstreamError("Codebuddy响应缺少有效回复内容", rawJson, 502, true)
  }
  const chunk = {
    id: parsed.id,
    object: "chat.completion.chunk",
    created: parsed.created,
    model: parsed.model,
    choices: [{
      index: 0,
      delta: choice.message,
      finish_reason: typeof choice.finish_reason === "string" && choice.finish_reason ? choice.finish_reason : "stop",
    }],
    ...(parsed.usage ? { usage: parsed.usage } : {}),
  }
  const sseBytes = sseEncoder.encode(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`)
  let consumed = false
  return {
    status: 200,
    ok: true,
    headers: { get: () => null },
    text: async () => rawJson,
    dataStream: {
      getReader() {
        return {
          async read() {
            if (consumed) return { done: true, value: undefined }
            consumed = true
            return { done: false, value: { toUint8Array: () => sseBytes } }
          },
          releaseLock() { },
        }
      },
    } as unknown as Response["dataStream"],
  }
}

function formatRaccoonRejection(status: number, detail: string): { message: string; cooldownMs?: number } {
  const risk = parseRaccoonRiskCode(detail)
  if (risk === 200109) {
    return {
      message: "Codebuddy账号触发上游风控冷却（200109），请暂停请求等待解除或切换其他账号",
      cooldownMs: 30 * 60_000,
    }
  }
  if (risk === 200108) {
    return {
      message: "Codebuddy账号已被上游限制模型调用（200108），请在官方客户端反馈解除",
      cooldownMs: 60 * 60_000,
    }
  }
  if (status === 429) {
    return { message: "Codebuddy请求过于频繁（HTTP 429），请稍后重试或开启多账号轮询" }
  }
  return { message: `Codebuddy请求被拒绝（HTTP ${status}）` }
}

// Non-blocking, serialized balance-delta backfill for CodeBuddy models when SSE usage omits credits.
const raccoonInFlight = new Map<string, { active: number; overlapped: boolean }>()
const raccoonBalanceQueue = new Map<string, Promise<void>>()
const raccoonBalanceSeq = new Map<string, number>()

function enterRaccoonFlight(uid: string) {
  const current = raccoonInFlight.get(uid)
  if (current) {
    current.active++
    current.overlapped = true
    return current
  }
  const entry = { active: 1, overlapped: false }
  raccoonInFlight.set(uid, entry)
  return entry
}

function leaveRaccoonFlight(uid: string, entry: { active: number; overlapped: boolean }): boolean {
  const wasOverlapped = entry.overlapped
  entry.active--
  if (entry.active <= 0 && raccoonInFlight.get(uid) === entry) raccoonInFlight.delete(uid)
  return wasOverlapped
}

function scheduleRaccoonCreditSync(account: Credential, requestId: string, beforeBalance: number | undefined, overlapped: boolean) {
  const uid = account.uid
  const seq = (raccoonBalanceSeq.get(uid) ?? 0) + 1
  raccoonBalanceSeq.set(uid, seq)
  const prev = raccoonBalanceQueue.get(uid) ?? Promise.resolve()
  const task = prev.catch(() => {}).then(async () => {
    await new Promise<void>(resolve => setTimeout(resolve, 400))
    const after = await raccoonBalance(account)
    updateAccount(uid, { credits: after, updatedAt: Date.now(), error: undefined })
    if (!overlapped && typeof beforeBalance === "number" && Number.isFinite(beforeBalance) && beforeBalance >= 0 && after <= beforeBalance) {
      const delta = Math.round((beforeBalance - after) * 10_000) / 10_000
      patchRequestCredits(requestId, uid, delta)
    }
  }).catch(() => {}).finally(() => {
    if (raccoonBalanceSeq.get(uid) === seq) raccoonBalanceQueue.delete(uid)
  })
  raccoonBalanceQueue.set(uid, task)
}

function hardCredit(status: number, detail: string): boolean {
  if (status === 402 || /"code"\s*:\s*"?14018"?(?=\s*[,}])/i.test(detail)) return true
  return status !== 429 && /insufficient credits?|no credits?|credits? exhausted|out of credits?|quota (?:exceeded|exhausted)|payment required|积分不足|额度不足|余额不足|积分用完|额度用尽|没有积分/i.test(detail)
}

function markExhausted(uid: string) {
  const now = Date.now()
  const china = new Date(now + 8 * 3_600_000)
  let until = Date.UTC(china.getUTCFullYear(), china.getUTCMonth(), china.getUTCDate(), 4) - 8 * 3_600_000
  if (until <= now) until += 86_400_000
  exhaustedUntil.set(uid, { until, at: now })
}

let lastAutoCatalogRefresh = 0
let inFlightCatalogRefresh: Promise<ModelEntry[]> | null = null
const lastAccountCatalogRefresh = new Map<string, number>()
const inFlightAccountRefresh = new Map<string, Promise<ModelEntry[]>>()

async function autoRefreshCatalog(focusUid?: string): Promise<ModelEntry[]> {
  const now = Date.now()
  if (focusUid) {
    const existing = inFlightAccountRefresh.get(focusUid)
    if (existing) return existing
    const last = lastAccountCatalogRefresh.get(focusUid) ?? 0
    if (now - last >= 3_000) {
      lastAccountCatalogRefresh.set(focusUid, now)
      const task = refreshAccountModels(focusUid)
        .catch(() => refreshModelCatalog().catch(() => modelCatalog()))
        .finally(() => { inFlightAccountRefresh.delete(focusUid) })
      inFlightAccountRefresh.set(focusUid, task)
      return task
    }
  }
  if (inFlightCatalogRefresh) return inFlightCatalogRefresh
  if (now - lastAutoCatalogRefresh < 15_000) return modelCatalog()
  lastAutoCatalogRefresh = now
  inFlightCatalogRefresh = refreshModelCatalog().catch(() => modelCatalog()).finally(() => { inFlightCatalogRefresh = null })
  return inFlightCatalogRefresh
}

const siteRealm = (site: string) => site === "raccoon" ? "raccoon" : site === "cn" ? "cn" : "global"
const realmLabel = (realm: string) => realm === "raccoon" ? "CodeBuddy" : realm === "cn" ? "WorkBuddy 国内站" : realm === "global" ? "WorkBuddy 国际站" : "WorkBuddy"

function modelRoute(model: string, catalog = modelCatalog()) {
  const prefix = model.match(/^(cn|global|sn):/)?.[1] ?? ""
  const explicit = prefix === "sn" ? "raccoon" : prefix
  const stripped = prefix ? model.slice(prefix.length + 1) : model
  let bareModel = stripped
  let listed = catalog.filter(item => item.id === bareModel)
  if (explicit === "raccoon" && !listed.some(item => item.realm === "raccoon")) {
    const snPrefixed = `sn-${stripped}`
    const snListed = catalog.filter(item => item.realm === "raccoon" && item.id === snPrefixed)
    if (snListed.length) {
      bareModel = snPrefixed
      listed = snListed
    }
  }
  let inferred = listed.length && listed.every(item => item.realm === "raccoon") ? "raccoon" : ""
  if (!explicit && !accountRotationEnabled()) {
    const fixedAcc = accounts().find(item => item.uid === fixedAccountUid() && item.enabled !== false)
    if (fixedAcc) {
      const fixedRealm = siteRealm(fixedAcc.site)
      if (!listed.length || listed.some(item => item.realm === fixedRealm)) inferred = fixedRealm
    }
  }
  if (!explicit && !inferred && !listed.length) {
    const active = accounts().filter(item => item.enabled !== false)
    if (active.length && active.every(item => item.site === "raccoon")) inferred = "raccoon"
  }
  return { bareModel, realm: explicit || inferred }
}

type CandidateResult = { uids: string[]; briefCooldownMs?: number; needsCatalogRefresh?: boolean; refreshUid?: string; emptyError?: Error }

function candidates(model: string, catalog: ModelEntry[], route: { bareModel: string; realm: string }, onlyUid?: string, preferredUid = "", afterRefresh = false): CandidateResult {
  const { realm, bareModel } = route
  const now = Date.now()
  const allAccounts = accounts()
  if (!allAccounts.length) return { uids: [], emptyError: new Error("尚未登录任何账号，请先在模型图中添加账号") }
  const locked = new Set(modelLocks().filter(item => item.model === bareModel).map(item => item.uid))
  const listed = catalog.filter(item => item.id === bareModel && (!realm || item.realm === realm))
  const realmMatches = (site: string) => realm ? realm === siteRealm(site) : site !== "raccoon"
  const realmAccounts = allAccounts.filter(item => realmMatches(item.site))
  const enabledRealmAccounts = realmAccounts.filter(item => onlyUid ? item.uid === onlyUid : item.enabled !== false)
  if (!onlyUid && !accountRotationEnabled()) {
    const fixed = fixedAccountUid()
    const account = allAccounts.find(item => item.uid === fixed)
    if (!account) return { uids: [], emptyError: new Error("固定账号不存在，请在账户页的轮询设置中重新选择") }
    if (account.enabled === false) return { uids: [], emptyError: new Error("固定账号当前未授权，请在首页重新开启 HTTP 服务") }
    const accRealm = siteRealm(account.site)
    if (!realmMatches(account.site)) {
      const name = account.nickname.trim() || account.uid
      return {
        uids: [],
        emptyError: new Error(`固定账号「${name}」（${realmLabel(accRealm)}）不支持 ${realmLabel(realm)} 的模型 ${bareModel}，请在模型图切换对应账号或开启自动轮询`),
      }
    }
    const fixedListed = listed.some(item => item.uids.includes(fixed))
    const fixedHasAnyCatalog = catalog.some(item => item.realm === accRealm && item.uids.includes(fixed))
    if (!fixedListed) {
      if (!afterRefresh) {
        return {
          uids: [],
          needsCatalogRefresh: true,
          refreshUid: fixed,
          emptyError: new Error(accRealm === "raccoon" ? "Codebuddy模型目录中没有该模型，请先刷新模型列表" : "固定账号不支持该模型或账号区域"),
        }
      }
      // After a targeted refresh: for CodeBuddy, still require catalog membership (unknown models silently fall back upstream).
      // For WorkBuddy, only reject when the fixed account actually loaded a non-empty catalog that excludes this model.
      if (accRealm === "raccoon" || fixedHasAnyCatalog) {
        const name = account.nickname.trim() || account.uid
        return {
          uids: [],
          emptyError: new Error(`固定账号「${name}」（${realmLabel(accRealm)}）的模型目录中不含 ${bareModel}，请刷新模型列表或切换账号`),
        }
      }
    }
    const exhausted = exhaustedUntil.get(fixed)
    if (exhausted && (exhausted.until <= now || (account.updatedAt ?? 0) > exhausted.at && (account.credits ?? 0) > 0)) exhaustedUntil.delete(fixed)
    if (account.credits === 0 || exhaustedUntil.has(fixed)) return { uids: [], emptyError: new ChatUpstreamError("固定账号额度已用尽", "", 402, true) }
    if (locked.has(fixed)) return { uids: [], emptyError: new ChatUpstreamError("固定账号的该模型正在限流", "", 429, true) }
    const remaining = activeCooldownUntil(fixed, now) - now
    if (remaining > 0) {
      if (remaining <= MAX_BRIEF_COOLDOWN_WAIT_MS) return { uids: [], briefCooldownMs: remaining }
      return { uids: [], emptyError: new ChatUpstreamError(`固定账号暂时受到上游限流，约 ${Math.ceil(remaining / 1000)} 秒后恢复`, "", 429, true, remaining) }
    }
    return { uids: [fixed] }
  }
  if (realm === "raccoon" && !listed.length) {
    return { uids: [], needsCatalogRefresh: enabledRealmAccounts.length > 0, emptyError: new Error("Codebuddy模型目录中没有该模型，请先刷新模型列表") }
  }
  const eligible = listed.length ? new Set(listed.flatMap(item => item.uids)) : null
  const pool = enabledRealmAccounts.filter(item => !eligible || eligible.has(item.uid))
  if (!pool.length) {
    if (!realmAccounts.length) {
      const label = realm === "raccoon" ? "CodeBuddy" : realm === "cn" ? "WorkBuddy 国内站" : realm === "global" ? "WorkBuddy 国际站" : "WorkBuddy"
      return { uids: [], emptyError: new Error(`尚未登录 ${label} 账号，请先在模型图中添加账号`) }
    }
    if (!enabledRealmAccounts.length) {
      return { uids: [], emptyError: new Error("账号当前未开启 HTTP 授权，请在首页重新开启服务") }
    }
    return {
      uids: [],
      needsCatalogRefresh: true,
      emptyError: new Error(`当前已启用账号不支持模型 ${bareModel}，请刷新模型列表或检查账号权限`),
    }
  }
  const start = pool.findIndex(item => item.uid === lastPicked.get(model)) + 1
  const rotated = [...pool.slice(start), ...pool.slice(0, start)]
  const withCredits = rotated.filter(item => {
    const exhausted = exhaustedUntil.get(item.uid)
    if (exhausted && (exhausted.until <= now || (item.updatedAt ?? 0) > exhausted.at && (item.credits ?? 0) > 0)) exhaustedUntil.delete(item.uid)
    return onlyUid ? item.uid === onlyUid : (item.credits !== 0 && !exhaustedUntil.has(item.uid))
  })
  if (!withCredits.length) {
    return { uids: [], emptyError: new ChatUpstreamError("当前可用账号额度已用尽", "", 402, true) }
  }
  const unlocked = withCredits.filter(item => !locked.has(item.uid))
  if (!unlocked.length) {
    return { uids: [], emptyError: new ChatUpstreamError(`模型 ${bareModel} 在所有可用账号上均处于上游限流锁定中`, "", 429, true) }
  }
  const available = unlocked.filter(item => activeCooldownUntil(item.uid, now) < now).map(item => item.uid)
  if (!available.length) {
    const minWait = Math.min(...unlocked.map(item => activeCooldownUntil(item.uid, now) - now).filter(ms => ms > 0))
    if (Number.isFinite(minWait) && minWait <= MAX_BRIEF_COOLDOWN_WAIT_MS) return { uids: [], briefCooldownMs: minWait }
    const waitSec = Number.isFinite(minWait) ? Math.max(1, Math.ceil(minWait / 1000)) : 15
    return { uids: [], emptyError: new ChatUpstreamError(`所有可用账号均处于上游限流冷却中，约 ${waitSec} 秒后自动恢复`, "", 429, true, Number.isFinite(minWait) ? minWait : undefined) }
  }
  if (preferredUid && available.includes(preferredUid)) return { uids: [preferredUid, ...available.filter(uid => uid !== preferredUid)] }
  return { uids: available }
}

function validateChat(request: ChatRequest): string {
  if (!request || typeof request.model !== "string" || !request.model.trim() || !Array.isArray(request.messages) || !request.messages.length)
    throw new Error("需要 model 和非空 messages 数组")
  return request.model.replace(/^(cn|global|sn):/, "")
}

type StartAttempt = (account: Credential) => void

// Each POST owns its native task. Disposing it must never cancel a shared/caller signal.
function upstreamAttempt(parent?: AbortSignal) {
  const controller = new AbortController()
  const abort = () => { try { controller.abort() } catch { } }
  parent?.addEventListener("abort", abort)
  if (parent?.aborted) abort()
  return { signal: controller.signal, dispose() { parent?.removeEventListener("abort", abort); abort() } }
}

async function requestChat(uid: string, request: ChatRequest, bareModel: string, session: ChatSession, agentType: "main" | "auxiliary",
  startAttempt: StartAttempt, signal?: AbortSignal, accepted?: () => void): Promise<RaccoonWireResponse> {
  let account: Credential
  try {
    account = await chatIO("credential", signal, () => freshCredential(uid))
  } catch (error) {
    if (signal?.aborted || error instanceof ClientClosedError || error instanceof ChatTransportError) throw error
    const msg = error instanceof Error ? error.message : String(error)
    throw new ChatUpstreamError(msg, msg, 401, true)
  }
  if (account.site === "raccoon") {
    const v2Url = `${accountBase(account)}/v2/chat/completions`
    const v1Url = `${accountBase(account)}/v1/chat/completions`
    const buildPayload = (stream: boolean, maxTokensOverride?: number) =>
      JSON.stringify(prepareRaccoonChatBody(request, bareModel, stream, maxTokensOverride))
    const sendRaccoon = async (url: string, payload: string) => {
      await paceRaccoonRequest(uid, signal)
      return chatIO("connect", signal, () => {
        startAttempt(account)
        return raccoonChatPost(url, account.accessToken, payload, signal)
      })
    }
    let payload = buildPayload(true)
    let response = await sendRaccoon(v2Url, payload)
    if (response.status === 401) {
      await chatIO("read", signal, () => response.text(), 401)
      try {
        account = await chatIO("credential", signal, () => freshRaccoonCredential(uid, 120_000, true))
      } catch (error) {
        if (signal?.aborted || error instanceof ClientClosedError) throw error
        throw new ChatUpstreamError("Codebuddy登录已失效，请在独立入口重新登录", "", 401, true)
      }
      response = await sendRaccoon(v2Url, payload)
    }
    if (response.status === 400) {
      const firstDetail = await chatIO("read", signal, () => response.text(), 400)
      const range = parseMaxTokensRange(firstDetail)
      if (range) {
        const clamped = Math.min(Math.max(2048, range.lo), range.hi)
        payload = buildPayload(true, clamped)
        response = await sendRaccoon(v2Url, payload)
      } else {
        const formatted = formatRaccoonRejection(400, firstDetail)
        throw new ChatUpstreamError(formatted.message, firstDetail, 400, true, formatted.cooldownMs)
      }
    }
    if (!response.ok) {
      const detail = await chatIO("read", signal, () => response.text(), response.status)
      const risk = parseRaccoonRiskCode(detail)
      if (!risk && isRaccoonGateway5xx(response.status)) {
        const v1Response = await sendRaccoon(v1Url, buildPayload(false))
        if (v1Response.ok) {
          const v1Raw = await chatIO("read", signal, () => v1Response.text(), 200)
          const synthetic = syntheticSSEFromCompletion(v1Raw)
          rateLimitStreak.delete(uid)
          coolUntil.delete(uid)
          accepted?.()
          return synthetic
        }
      }
      const formatted = formatRaccoonRejection(response.status, detail)
      const retryAfterMs = formatted.cooldownMs ?? parseRetryAfterMs(response.headers.get("retry-after"))
      throw new ChatUpstreamError(formatted.message, detail, response.status, true, retryAfterMs)
    }
    const contentType = (response.headers.get("content-type") ?? "").toLowerCase()
    if (contentType && !contentType.includes("text/event-stream")) {
      const raw = await chatIO("read", signal, () => response.text(), 200)
      const risk = parseRaccoonRiskCode(raw)
      if (risk) {
        const formatted = formatRaccoonRejection(risk === 200108 ? 403 : 429, raw)
        throw new ChatUpstreamError(formatted.message, raw, risk === 200108 ? 403 : 429, true, formatted.cooldownMs)
      }
      try {
        const direct = syntheticSSEFromCompletion(raw)
        rateLimitStreak.delete(uid)
        coolUntil.delete(uid)
        accepted?.()
        return direct
      } catch {
        const v1Response = await sendRaccoon(v1Url, buildPayload(false))
        if (v1Response.ok) {
          const v1Raw = await chatIO("read", signal, () => v1Response.text(), 200)
          const synthetic = syntheticSSEFromCompletion(v1Raw)
          rateLimitStreak.delete(uid)
          coolUntil.delete(uid)
          accepted?.()
          return synthetic
        }
        throw new ChatUpstreamError("Codebuddy未返回有效事件流，请稍后重试", raw, 502, true)
      }
    }
    rateLimitStreak.delete(uid)
    coolUntil.delete(uid)
    accepted?.()
    return response
  }

  const conversationId = session.cacheSource ? generatedConversationId(uid, session.cacheSource) : timeOrderedId()
  const options = request.stream_options
  const body: Record<string, unknown> = { ...request, model: bareModel, stream: true,
    stream_options: { ...(options && typeof options === "object" && !Array.isArray(options) ? options : {}), include_usage: true } }
  if (body.max_completion_tokens != null && body.max_tokens == null) { body.max_tokens = body.max_completion_tokens; delete body.max_completion_tokens }
  if (!(typeof body.prompt_cache_key === "string" && body.prompt_cache_key.trim()) && session.cacheSource)
    body.prompt_cache_key = await generatedCacheKey(uid, session.cacheSource)
  const outgoing = prepareReasoning(body)
  const requestBody = JSON.stringify(outgoing)
  const WORKBUDDY_HEADERS_TIMEOUT_MS = 90_000
  const send = async () => chatIO("connect", signal, async () => {
    startAttempt(account)
    const url = `${accountBase(account)}/v2/chat/completions`
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const fetchPromise = fetch(url, { method: "POST", timeout: 600, signal, handleRedirect: async () => null,
      headers: chatHeaders(account, conversationId, agentType), body: requestBody })
    try {
      return await Promise.race([
        fetchPromise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true
            const err = new Error("Request timed out")
            err.name = "TimeoutError"
            reject(err)
          }, WORKBUDDY_HEADERS_TIMEOUT_MS)
        }),
      ])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      if (timedOut) fetchPromise.catch(() => {})
    }
  })
  let response = await send()
  if (response.status === 401 && !!account.refreshToken) {
    // A definite initial auth rejection did not start generation. Refresh once,
    // unlike ambiguous socket/5xx/SSE failures which must never replay a POST.
    await chatIO("read", signal, () => response.text(), 401)
    try {
      account = await chatIO("credential", signal, () => freshCredential(uid, 5 * 60_000, true))
    } catch (error) {
      if (signal?.aborted || error instanceof ClientClosedError) throw error
      throw new ChatUpstreamError("WorkBuddy登录已失效，请重新授权", "", 401, true)
    }
    response = await send()
  }
  if (!response.ok) {
    const detail = await chatIO("read", signal, () => response.text(), response.status)
    const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"))
    throw new ChatUpstreamError(
      `上游 HTTP ${response.status}：${detail.slice(0, 220)}`,
      detail, response.status, true, retryAfterMs,
    )
  }
  rateLimitStreak.delete(uid)
  coolUntil.delete(uid)
  // Bind on acceptance, not completion: an interrupted first answer is still the same session.
  accepted?.()
  return response
}

function trackAttempt(bareModel: string, requestId: string, requestAt: number) {
  let started: { at: number; model: string; accountUid: string; account: Credential } | undefined
  let generatedAt: number | undefined
  let rejected = false
  let reportedUsage: Usage | undefined
  let beforeBalance: number | undefined
  let raccoonFlight: { active: number; overlapped: boolean } | undefined
  let settled = false
  return {
    start(account: Credential) {
      if (raccoonFlight && started) {
        leaveRaccoonFlight(started.accountUid, raccoonFlight)
        raccoonFlight = undefined
      }
      started = {
        at: Date.now(),
        model: `${account.site === "raccoon" ? "raccoon" : account.site === "cn" ? "cn" : "global"}:${bareModel}`,
        accountUid: account.uid,
        account,
      }
      if (account.site === "raccoon") {
        beforeBalance = accounts().find(item => item.uid === account.uid)?.credits
        raccoonFlight = enterRaccoonFlight(account.uid)
      }
    },
    observe(usage: Usage | undefined, finishedAt?: number) {
      reportedUsage = usage
      if (finishedAt !== undefined) generatedAt ??= finishedAt
    },
    reject(error: unknown) {
      rejected = error instanceof ChatUpstreamError && error.initialRejection && (error.status ?? 0) >= 400 && (error.status ?? 0) < 500
    },
    releaseFlight() {
      if (raccoonFlight && started) {
        const overlapped = leaveRaccoonFlight(started.accountUid, raccoonFlight)
        raccoonFlight = undefined
        return overlapped
      }
      return false
    },
    finish(result?: Record<string, unknown>, skipRecord = false) {
      if (settled) return
      settled = true
      const overlapped = this.releaseFlight()
      if (!started || skipRecord) return
      const credits = recordAttempt(started, requestId, requestAt, !!result, reportedUsage, generatedAt, rejected)
      if (result && started.account.site === "raccoon" && credits == null) {
        scheduleRaccoonCreditSync(started.account, requestId, beforeBalance, overlapped)
      }
    },
  }
}

function recordAttempt(started: { at: number; model: string; accountUid: string }, requestId: string, requestAt: number,
  ok: boolean, reportedUsage: Usage | undefined,
  generatedAt: number | undefined, rejected: boolean): number | undefined {
  const at = Date.now()
  const usage = reportedUsage && finalizeUsage(reportedUsage)
  const tokens = count(usage?.total_tokens)
  const credits = extractCredits(usage)
  const hit = cacheHitTokens(usage)
  const prompt = count(usage?.prompt_tokens)
  const miss = count(usage?.prompt_cache_miss_tokens) ?? (hit != null && prompt != null && hit <= prompt ? prompt - hit : undefined)
  recordRequest({ at: requestAt, requestId, model: started.model, accountUid: started.accountUid, ok,
    ...(ok ? { durationMs: Math.max(0, (generatedAt ?? at) - started.at) } : {}), ...(rejected ? { rejected: true } : {}),
    ...(tokens != null ? { tokens } : {}), ...(credits != null ? { creditsSpent: credits } : {}),
    ...(hit != null && miss != null ? { cacheHitTokens: hit, cacheMissTokens: miss } : {}),
  })
  return credits
}

const ADAPTIVE_429_COOLDOWNS_MS = [12_000, 25_000, 45_000, 60_000]
const MAX_429_RETRIES = 2
const MAX_TRANSIENT_RETRIES = 1
const SAME_ACCOUNT_429_BACKOFF_MS = [1_500, 3_500]
const MAX_BRIEF_COOLDOWN_WAIT_MS = 15_000
const STREAM_READ_IDLE_TIMEOUT_MS = 120_000

function retryAfterError(uid: string, bareModel: string, error: unknown, canSwitchAccount: boolean): boolean {
  if (!(error instanceof ChatUpstreamError)) return false
  if (error instanceof ChatTransportError) {
    if ((error.phase === "credential" || error.phase === "connect") && error.reason !== "被中止") {
      if (canSwitchAccount) setCooldown(uid, Date.now() + 12_000)
      return canSwitchAccount
    }
    return false
  }
  const status = error.status ?? 200
  if (status === 401 && error.initialRejection) {
    if (canSwitchAccount) setCooldown(uid, Date.now() + 60_000)
    return canSwitchAccount
  }
  const lock = modelLimit(error.detail)
  const credit = hardCredit(status, error.detail)
  const risk = parseRaccoonRiskCode(error.detail)
  if (risk === 200109 || risk === 200108) {
    setCooldown(uid, Date.now() + (risk === 200108 ? 60 * 60_000 : 30 * 60_000))
    return error.initialRejection
  }
  if (lock) setModelLock(uid, bareModel, lock.until, lock.reason, lock.estimated)
  else if (credit) markExhausted(uid)
  else if (status === 429) {
    const streak = (rateLimitStreak.get(uid) ?? 0) + 1
    rateLimitStreak.set(uid, streak)
    const fallback = ADAPTIVE_429_COOLDOWNS_MS[Math.min(streak - 1, ADAPTIVE_429_COOLDOWNS_MS.length - 1)]
    const cooldownMs = error.retryAfterMs ? Math.min(60_000, Math.max(1_000, error.retryAfterMs)) : fallback
    setCooldown(uid, Date.now() + cooldownMs)
  } else if (status >= 500 && canSwitchAccount) {
    setCooldown(uid, Date.now() + 20_000)
  }
  return canSwitchAfterRejection(error, !!lock || credit)
}

type ObserveUsage = (usage: Usage | undefined, finishedAt?: number) => void
const requestedChoices = (request: ChatRequest) => typeof request.n === "number" && Number.isSafeInteger(request.n) && request.n > 0 ? request.n : 1
type ChatOptions = { onlyUid?: string; agentType?: "main" | "auxiliary"; signal?: AbortSignal; streamBatch?: StreamBatchSink }

async function runChat(request: ChatRequest, options: ChatOptions): Promise<Record<string, unknown>> {
  const bareModel = validateChat(request)
  const requestId = timeOrderedId(), requestAt = Date.now()
  let catalog = modelCatalog()
  let route = modelRoute(request.model, catalog)
  const needsSession = route.realm !== "raccoon" || (!options.onlyUid && accountRotationEnabled())
  const session: ChatSession = needsSession ? await chatSession(request) : { routeKey: "", cacheSource: "" }
  let routeKey = session.routeKey ? `${route.realm || "cn"}:${session.routeKey}` : ""
  let preferredUid = !options.onlyUid && accountRotationEnabled() && routeKey ? boundAccount(routeKey) : ""
  let resolved = candidates(request.model, catalog, route, options.onlyUid, preferredUid, false)
  let refreshedCatalog = false
  if (!resolved.uids.length && (resolved.needsCatalogRefresh || modelCatalogNeedsRefresh())) {
    catalog = await chatIO("connect", options.signal, () => autoRefreshCatalog(resolved.refreshUid))
    refreshedCatalog = true
    route = modelRoute(request.model, catalog)
    routeKey = session.routeKey ? `${route.realm || "cn"}:${session.routeKey}` : ""
    preferredUid = !options.onlyUid && accountRotationEnabled() && routeKey ? boundAccount(routeKey) : ""
    resolved = candidates(request.model, catalog, route, options.onlyUid, preferredUid, true)
  }
  if (!resolved.uids.length && resolved.briefCooldownMs) {
    await sleepWithSignal(resolved.briefCooldownMs + 50, options.signal)
    resolved = candidates(request.model, catalog, route, options.onlyUid, preferredUid, refreshedCatalog)
  }
  const uids = resolved.uids
  if (!uids.length) throw resolved.emptyError ?? new Error("没有可用账号，请检查账号启用状态、额度和模型权限")
  const upstreamModel = route.bareModel || bareModel
  const choiceCount = requestedChoices(request)
  let lastError: Error | null = null
  for (let index = 0; index < uids.length; index++) {
    const uid = uids[index]
    if (options.streamBatch && options.signal?.aborted) throw new Error("客户端连接已关闭")
    if (!options.onlyUid && accountRotationEnabled() && uid !== preferredUid) {
      if (lastPicked.size >= MAX_LAST_PICKED && !lastPicked.has(request.model)) lastPicked.delete(lastPicked.keys().next().value!)
      lastPicked.set(request.model, uid)
    }
    const canSwitchAccount = !options.onlyUid && accountRotationEnabled() && index < uids.length - 1
    let sameRetry = 0
    let transientRetry = 0
    while (true) {
      const transport = upstreamAttempt(options.signal)
      const attempt = trackAttempt(upstreamModel, requestId, requestAt)
      let result: Record<string, unknown> | undefined
      let retrySameAccount = false
      let retryDelayMs = 0
      try {
        const response = await requestChat(uid, request, upstreamModel, session, options.agentType ?? "main", attempt.start, transport.signal, () => {
          if (routeKey && !options.onlyUid && accountRotationEnabled()) bindAccount(routeKey, uid)
        })
        result = await forwardEvents(response, upstreamModel, options.streamBatch, transport.signal, choiceCount, attempt.observe)
        return result
      } catch (error) {
        attempt.reject(error)
        const isTransient429 = error instanceof ChatUpstreamError && !(error instanceof ChatTransportError)
          && error.initialRejection && error.status === 429
          && (!error.retryAfterMs || error.retryAfterMs <= 10_000)
        const isPreWriteDrop = error instanceof ChatTransportError && error.beforeWrite && error.reason !== "被中止"
        const canRetryTransientHere = !options.signal?.aborted && transientRetry < MAX_TRANSIENT_RETRIES
          && (isPreWriteDrop || (!canSwitchAccount && isTransientPreStreamError(error)))
        if (isTransient429 && !canSwitchAccount && sameRetry < MAX_429_RETRIES && !options.signal?.aborted) {
          retrySameAccount = true
          const baseDelay = error.retryAfterMs ? Math.min(error.retryAfterMs, 8_000) : SAME_ACCOUNT_429_BACKOFF_MS[sameRetry]
          retryDelayMs = baseDelay + Math.floor(Math.random() * 400)
          sameRetry++
        } else if (canRetryTransientHere) {
          retrySameAccount = true
          retryDelayMs = (isPreWriteDrop ? 320 : 600) + Math.floor(Math.random() * 320)
          transientRetry++
        } else {
          const retryable = retryAfterError(uid, upstreamModel, error, canSwitchAccount)
          if (retryable && routeKey) unbindAccount(routeKey, uid)
          lastError = error instanceof ChatUpstreamError || error instanceof ClientClosedError ? error : new ChatUpstreamError(error instanceof Error ? error.message : String(error))
          if (!retryable || options.signal?.aborted || !canSwitchAccount) {
            return Promise.reject(lastError)
          }
          break
        }
      } finally {
        transport.dispose()
        attempt.finish(result, retrySameAccount)
      }
      if (retrySameAccount) {
        await sleepWithSignal(retryDelayMs, options.signal)
        continue
      }
      break
    }
  }
  throw lastError ?? new Error("请求失败")
}

export function completeChat(request: ChatRequest, onlyUid?: string, agentType: "main" | "auxiliary" = "main", signal?: AbortSignal): Promise<Record<string, unknown>> {
  return runChat(request, { onlyUid, agentType, signal })
}

async function forwardEvents(
  response: Pick<Response, "dataStream"> & { headers?: { get(name: string): string | null } },
  bareModel: string,
  onEvents: StreamBatchSink | undefined,
  signal: AbortSignal,
  choiceCount: number,
  observe?: ObserveUsage,
): Promise<Record<string, unknown>> {
  const reader = response.dataStream.getReader()
  const decoder = new StringDecoder("utf8")
  const isStreaming = onEvents !== undefined
  let pending = "", eventData: string[] = [], done = false, bytesRead = 0, streamingEvents = false
  let rawBody = ""
  let forwardingMs = 0
  let batch: Record<string, unknown>[] = []
  const aggregate = newAggregate(bareModel)
  const headerCredits = extractCredits(undefined, undefined, response.headers)
  if (headerCredits !== undefined) aggregate.credits = headerCredits
  const finishedChoices = new Set<number>()
  // Usage is optional after every choice has finished. Never hold a completed answer
  // (and its conversation slot) for the native fetch's 600-second timeout.
  const trailerExpired = Symbol("optional usage trailer expired")
  let trailerDeadline: number | undefined
  const flushBatch = async () => {
    if (!batch.length || !onEvents) return
    const outgoing = batch
    batch = []
    const writingAt = Date.now()
    await onEvents(outgoing)
    forwardingMs += Math.max(0, Date.now() - writingAt)
  }
  const dispatch = () => {
    if (!eventData.length) return
    const payload = eventData.join("\n").trim()
    eventData = []
    if (payload === "[DONE]") { done = true; aggregate.sawDone = true; observe?.(effectiveUsage(aggregate), Date.now() - forwardingMs); return }
    let event: any
    try { event = JSON.parse(payload) } catch { throw new ChatUpstreamError("上游事件流格式错误") }
    try { addSSEEvent(aggregate, event, !isStreaming) }
    catch (error) { observe?.(effectiveUsage(aggregate)); throw error }
    for (const choice of Array.isArray(event.choices) ? event.choices : []) {
      const index = choice?.index ?? 0
      if (Number.isInteger(index) && index >= 0 && index < choiceCount && typeof choice?.finish_reason === "string" && choice.finish_reason)
        finishedChoices.add(index)
    }
    if (finishedChoices.size === choiceCount) trailerDeadline ??= Date.now() + 3_000
    observe?.(effectiveUsage(aggregate), finishedChoices.size === choiceCount ? Date.now() - forwardingMs : undefined)
    streamingEvents = true
    rawBody = ""
    if (!onEvents || !Array.isArray(event.choices) || !event.choices.length) return
    // The gateway emits one consolidated usage chunk, not an interim sample on each delta.
    delete event.usage
    batch.push(event)
  }
  const consume = async (text: string) => {
    pending += text
    let start = 0
    while (!done) {
      const end = pending.indexOf("\n", start)
      if (end < 0) break
      const line = pending.slice(start, end > start && pending.charCodeAt(end - 1) === 13 ? end - 1 : end)
      start = end + 1
      if (!line) {
        try { dispatch() }
        catch (error) {
          if (start > 0) pending = pending.slice(start)
          await flushBatch()
          throw error
        }
        if (batch.length >= 32) await flushBatch()
      } else if (line.startsWith("data:")) eventData.push(line.slice(5).trimStart())
    }
    if (start > 0) pending = pending.slice(start)
    if (batch.length) await flushBatch()
  }
  type ReadResult = Awaited<ReturnType<typeof reader.read>>
  let readTimer: ReturnType<typeof setTimeout> | undefined
  const read = () => {
    const now = Date.now()
    if (trailerDeadline !== undefined) {
      const remaining = trailerDeadline - now
      if (remaining <= 0) return Promise.reject(trailerExpired)
      return new Promise<ReadResult>((resolve, reject) => {
        readTimer = setTimeout(() => reject(trailerExpired), remaining)
        reader.read().then(resolve, reject)
      })
    }
    return new Promise<ReadResult>((resolve, reject) => {
      readTimer = setTimeout(() => {
        const err = new Error("Request timed out")
        err.name = "TimeoutError"
        reject(err)
      }, STREAM_READ_IDLE_TIMEOUT_MS)
      reader.read().then(resolve, reject)
    })
  }
  try {
    while (!done) {
      let chunk: ReadResult
      try { chunk = await chatIO("read", signal, read) }
      catch (error) {
        if (error !== trailerExpired && (!(error instanceof ChatTransportError) || !error.interruptedStream || finishedChoices.size !== choiceCount)) throw error
        // Every choice finished: a stalled/reset optional trailer must not invalidate the answer.
        pending = ""; eventData = []
        break
      } finally { if (readTimer !== undefined) { clearTimeout(readTimer); readTimer = undefined } }
      if (chunk.done) break
      const value = chunk.value
      if (!value) { throw new ChatUpstreamError("上游响应解码失败") }
      const bytes = value.toUint8Array()
      if (!bytes) { throw new ChatUpstreamError("上游响应解码失败") }
      bytesRead += bytes.length
      if (bytesRead > 12 * 1024 * 1024) throw new ChatUpstreamError("上游响应超过 12 MB")
      // This runtime's StringDecoder uses Buffer.copy for split UTF-8 sequences.
      const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) as Uint8Array<ArrayBuffer>
      const decoded = decoder.write(buffer)
      if (!streamingEvents && !onEvents) rawBody += decoded
      await consume(decoded)
    }
    await consume(decoder.end())
    if (pending) await consume("\n")
    try { dispatch() } finally { await flushBatch() }
    if (!streamingEvents && rawBody && modelLimit(rawBody)) throw new ChatUpstreamError("上游模型限流", rawBody)
    if (!done && finishedChoices.size !== choiceCount) throw new ChatTransportError("read", "连接提前结束")
    return aggregateResult(aggregate, !isStreaming)
  } finally {
    if (readTimer !== undefined) clearTimeout(readTimer)
    // 不能调 reader.cancel()：它会立刻把流的 errorSignaled 置位，而原生 URLSession 的 completion
    // 回调随后仍会调用 controller.close()，那里抛 "Stream is errored"（任务已完成时原生 cancel
    // 是空操作，所以取消并不能阻止 completion 到达）。中断上游交给 AbortSignal，这里只释放读锁。
    try { reader.releaseLock() } catch { }
  }
}

// Once the generation POST is sent, missing output doesn't prove it is safe to resend.
export async function readChatStream(open: () => Promise<Pick<Response, "dataStream">>, bareModel: string,
  onEvent: StreamSink, signal: AbortSignal, choiceCount = 1, observe?: ObserveUsage) {
  if (signal.aborted) throw new ClientClosedError()
  return forwardEvents(await open(), bareModel, async events => {
    for (const event of events) await onEvent(event)
  }, signal, choiceCount, observe)
}

export function streamChatBatch(request: ChatRequest, onEvents: StreamBatchSink, signal: AbortSignal): Promise<Record<string, unknown>> {
  return runChat(request, { streamBatch: onEvents, signal })
}

export function streamChat(request: ChatRequest, onEvent: StreamSink, signal: AbortSignal): Promise<Record<string, unknown>> {
  return runChat(request, {
    streamBatch: async events => { for (const event of events) await onEvent(event) },
    signal,
  })
}
