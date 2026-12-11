import { AbortController, fetch, type AbortSignal, type Response } from "scripting"
import { StringDecoder } from "node:string_decoder"
import { accountRotationEnabled, accounts, fixedAccountUid, modelCatalog, modelLocks, recordRequest, setModelLock, type Credential } from "./store"
import { accountBase, chatHeaders, freshCredential, timeOrderedId } from "./upstream"
import { prepareReasoning } from "./reasoning"
import { bindAccount, boundAccount, chatSession, generatedCacheKey, generatedConversationId, unbindAccount, type ChatSession } from "./chatRouting"
import { chatIO, ChatTransportError, ChatUpstreamError, ClientClosedError, canSwitchAfterRejection } from "./chatErrors"
import { cacheHitTokens, count, creditCount, finalizeUsage, mergeUsage, type Usage } from "./usage"
export { ChatUpstreamError } from "./chatErrors"

export type ChatRequest = { model: string; messages: unknown[]; stream?: boolean; [key: string]: unknown }
type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } }
type StreamSink = (event: Record<string, unknown>) => Promise<void>

function modelLimit(detail: string): { until: number; reason: string; estimated: boolean } | null {
  const code = detail.match(/"code"\s*:\s*"?(6004|14003|6000)"?/i)?.[1]
  if (!code || code === "6000" && !detail.includes("切换其他模型")) return null
  const reason = (() => { try { const body = JSON.parse(detail); return String(body.msg || body.message || body.error?.message || detail) } catch { return detail } })()
  const time = detail.match(/(?:将在\s*|reset at\s*)(\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d)(?:\s*UTC\+8)?/i)?.[1]
  const parsed = time ? Date.parse(time.replace(" ", "T") + "+08:00") : NaN
  const estimated = !Number.isFinite(parsed) || parsed <= Date.now()
  return { until: estimated ? Date.now() + (code === "14003" ? 60_000 : 600_000) : parsed, reason, estimated }
}

export function aggregateSSE(frames: string, requestedModel: string): Record<string, unknown> {
  let id = "", model = requestedModel, created = Math.floor(Date.now() / 1000), content = "", reasoning = ""
  let finishReason = "stop", usage: Usage | undefined, sawChoice = false, sawDone = false, sawFinish = false
  const tools = new Map<number, ToolCall>()
  for (const line of frames.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue
    const payload = line.slice(5).trim()
    if (payload === "[DONE]") { sawDone = true; break }
    let event: any
    try { event = JSON.parse(payload) } catch { throw new ChatUpstreamError("上游事件流格式错误") }
    if (event.error || event.code && event.code !== 0) throw new ChatUpstreamError(String(event.error?.message || event.error || event.msg || "上游生成失败"), JSON.stringify(event))
    if (typeof event.id === "string" && !id) id = event.id
    if (typeof event.model === "string") model = event.model
    if (Number.isFinite(event.created)) created = event.created
    usage = mergeUsage(usage, event.usage)
    const choice = event.choices?.[0]
    if (!choice) continue
    sawChoice = true
    if (typeof choice.finish_reason === "string" && choice.finish_reason) { finishReason = choice.finish_reason; sawFinish = true }
    const delta = choice.delta || choice.message
    if (!delta) continue
    if (typeof delta.content === "string") content += delta.content
    if (typeof delta.reasoning_content === "string") reasoning += delta.reasoning_content
    for (const part of delta.tool_calls ?? []) {
      const index = Number.isInteger(part.index) ? part.index : 0
      const current = tools.get(index) ?? { id: part.id || `call_${index}`, type: "function", function: { name: "", arguments: "" } }
      if (part.id) current.id = part.id
      if (part.function?.name) current.function.name += part.function.name
      if (part.function?.arguments) current.function.arguments += part.function.arguments
      tools.set(index, current)
    }
  }
  if (!sawChoice || !sawDone && !sawFinish) throw new ChatUpstreamError("上游响应不完整")
  const message: Record<string, unknown> = { role: "assistant", content }
  if (reasoning) message.reasoning_content = reasoning
  if (tools.size) {
    const calls = [...tools.entries()].sort(([a], [b]) => a - b).map(([, call]) => call)
    message.tool_calls = calls
  }
  const result: Record<string, unknown> = {
    id: id || `chatcmpl-${Date.now()}`, object: "chat.completion", created, model,
    choices: [{ index: 0, message, finish_reason: finishReason }],
  }
  if (usage) result.usage = finalizeUsage(usage)
  return result
}

const coolUntil = new Map<string, number>()
const exhaustedUntil = new Map<string, { until: number; at: number }>()
const lastPicked = new Map<string, string>()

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

function candidates(model: string, onlyUid?: string, preferredUid = ""): string[] {
  const realm = model.startsWith("global:") ? "global" : model.startsWith("cn:") ? "cn" : ""
  const bareModel = model.replace(/^(cn|global):/, "")
  const now = Date.now()
  const locked = new Set(modelLocks().filter(item => item.model === bareModel).map(item => item.uid))
  const listed = modelCatalog().filter(item => item.id === bareModel && (!realm || item.realm === realm))
  const eligible = listed.length ? new Set(listed.flatMap(item => item.uids)) : null
  const pool = accounts().filter(item => (onlyUid || item.enabled !== false) &&
    (!realm || realm === "cn" && item.site === "cn" || realm === "global" && item.site !== "cn") &&
    (!eligible || eligible.has(item.uid)))
  if (!onlyUid && !accountRotationEnabled()) {
    const fixed = fixedAccountUid()
    const account = accounts().find(item => item.uid === fixed)
    if (!account) throw new Error("固定账号不存在，请在首页「同步与轮询」中重新选择")
    if (account.enabled === false) throw new Error("固定账号当前未授权，请在首页重新开启 HTTP 服务")
    if (!pool.some(item => item.uid === fixed)) throw new Error("固定账号不支持该模型或账号区域")
    const exhausted = exhaustedUntil.get(fixed)
    if (exhausted && (exhausted.until <= now || (account.updatedAt ?? 0) > exhausted.at && (account.credits ?? 0) > 0)) exhaustedUntil.delete(fixed)
    if (account.credits === 0 || exhaustedUntil.has(fixed)) throw new Error("固定账号额度已用尽")
    if (locked.has(fixed)) throw new Error("固定账号的该模型正在限流")
    if ((coolUntil.get(fixed) ?? 0) >= now) throw new Error("固定账号暂时受到上游限流")
    return [fixed]
  }
  const start = pool.findIndex(item => item.uid === lastPicked.get(model)) + 1
  const available = [...pool.slice(start), ...pool.slice(0, start)].filter(item => {
    const exhausted = exhaustedUntil.get(item.uid)
    if (exhausted && (exhausted.until <= now || (item.updatedAt ?? 0) > exhausted.at && (item.credits ?? 0) > 0)) exhaustedUntil.delete(item.uid)
    return (!onlyUid || item.uid === onlyUid) && (onlyUid || item.credits !== 0 && !exhaustedUntil.has(item.uid))
      && (coolUntil.get(item.uid) ?? 0) < now && !locked.has(item.uid)
  }).map(item => item.uid)
  if (preferredUid && available.includes(preferredUid)) return [preferredUid, ...available.filter(uid => uid !== preferredUid)]
  return available
}

function validateChat(request: ChatRequest): string {
  if (!request || typeof request.model !== "string" || !request.model.trim() || !Array.isArray(request.messages) || !request.messages.length)
    throw new Error("需要 model 和非空 messages 数组")
  return request.model.replace(/^(cn|global):/, "")
}

type StartAttempt = (account: Credential) => void

async function requestChat(uid: string, request: ChatRequest, bareModel: string, session: ChatSession, agentType: "main" | "auxiliary",
  startAttempt: StartAttempt, signal?: AbortSignal): Promise<Response> {
  const account: Credential = await chatIO("credential", signal, () => freshCredential(uid))
  const conversationId = session.cacheSource ? generatedConversationId(uid, session.cacheSource) : timeOrderedId()
  const options = request.stream_options
  const body: Record<string, unknown> = { ...request, model: bareModel, stream: true,
    stream_options: { ...(options && typeof options === "object" && !Array.isArray(options) ? options : {}), include_usage: true } }
  if (body.max_completion_tokens != null && body.max_tokens == null) { body.max_tokens = body.max_completion_tokens; delete body.max_completion_tokens }
  if (!(typeof body.prompt_cache_key === "string" && body.prompt_cache_key.trim()) && session.cacheSource)
    body.prompt_cache_key = await generatedCacheKey(uid, session.cacheSource)
  const outgoing = prepareReasoning(body)
  const requestBody = JSON.stringify(outgoing)
  const url = `${accountBase(account)}/v2/chat/completions`
  const headers = chatHeaders(account, conversationId, agentType)
  const response = await chatIO("connect", signal, () => {
    startAttempt(account)
    return fetch(url, { method: "POST", timeout: 600, signal, handleRedirect: async () => null, headers, body: requestBody })
  })
  if (!response.ok) {
    const detail = await chatIO("read", signal, () => response.text(), response.status)
    throw new ChatUpstreamError(`上游 HTTP ${response.status}：${detail.slice(0, 220)}`, detail, response.status, true)
  }
  return response
}

function trackAttempt(bareModel: string, requestId: string, requestAt: number) {
  let started: { at: number; model: string; accountUid: string } | undefined
  let generatedAt: number | undefined
  let rejected = false
  let reportedUsage: Usage | undefined
  return {
    start(account: Credential) {
      started = { at: Date.now(), model: `${account.site === "cn" ? "cn" : "global"}:${bareModel}`, accountUid: account.uid }
    },
    observe(usage: Usage | undefined, finishedAt?: number) {
      reportedUsage = usage
      if (finishedAt !== undefined) generatedAt ??= finishedAt
    },
    reject(error: unknown) {
      rejected = error instanceof ChatUpstreamError && error.initialRejection && (error.status ?? 0) >= 400 && (error.status ?? 0) < 500
    },
    finish(result?: Record<string, unknown>) {
      if (started) recordAttempt(started, requestId, requestAt, !!result, reportedUsage, generatedAt, rejected)
    },
  }
}

function recordAttempt(started: { at: number; model: string; accountUid: string }, requestId: string, requestAt: number,
  ok: boolean, reportedUsage: Usage | undefined,
  generatedAt: number | undefined, rejected: boolean) {
  const at = Date.now()
  const usage = reportedUsage && finalizeUsage(reportedUsage)
  const tokens = count(usage?.total_tokens)
  const credits = creditCount(usage?.credit)
  const hit = cacheHitTokens(usage)
  const prompt = count(usage?.prompt_tokens)
  const miss = count(usage?.prompt_cache_miss_tokens) ?? (hit != null && prompt != null && hit <= prompt ? prompt - hit : undefined)
  recordRequest({ at: requestAt, requestId, model: started.model, accountUid: started.accountUid, ok,
    ...(ok ? { durationMs: Math.max(0, (generatedAt ?? at) - started.at) } : {}), ...(rejected ? { rejected: true } : {}),
    ...(tokens != null ? { tokens } : {}), ...(credits != null ? { creditsSpent: credits } : {}),
    ...(hit != null && miss != null ? { cacheHitTokens: hit, cacheMissTokens: miss } : {}),
  })
}

function retryAfterError(uid: string, bareModel: string, error: unknown): boolean {
  if (!(error instanceof ChatUpstreamError) || error instanceof ChatTransportError) return false
  const status = error.status ?? 200
  const lock = modelLimit(error.detail)
  const credit = hardCredit(status, error.detail)
  if (lock) setModelLock(uid, bareModel, lock.until, lock.reason, lock.estimated)
  else if (credit) markExhausted(uid)
  else if (status === 429 || status >= 500) coolUntil.set(uid, Date.now() + 60_000)
  return canSwitchAfterRejection(error, !!lock || credit)
}

export async function completeChat(request: ChatRequest, onlyUid?: string, agentType: "main" | "auxiliary" = "main", signal?: AbortSignal): Promise<Record<string, unknown>> {
  const bareModel = validateChat(request)
  const requestId = timeOrderedId(), requestAt = Date.now()
  const session = await chatSession(request)
  const routeKey = session.routeKey ? `${request.model.startsWith("global:") ? "global" : "cn"}:${session.routeKey}` : ""
  const preferredUid = !onlyUid && accountRotationEnabled() && routeKey ? boundAccount(routeKey) : ""
  const uids = candidates(request.model, onlyUid, preferredUid)
  const readSignal = signal ?? new AbortController().signal
  if (!uids.length) throw new Error("没有可用账号，请检查账号启用状态、额度和模型权限")
  let lastError: Error | null = null
  for (const uid of uids) {
    if (!onlyUid && accountRotationEnabled() && uid !== preferredUid) lastPicked.set(request.model, uid)
    const attempt = trackAttempt(bareModel, requestId, requestAt)
    let result: Record<string, unknown> | undefined
    try {
      const response = await requestChat(uid, request, bareModel, session, agentType, attempt.start, readSignal)
      result = await forwardEvents(response, bareModel, undefined, readSignal, requestedChoices(request), attempt.observe)
      if (routeKey && !onlyUid && accountRotationEnabled()) bindAccount(routeKey, uid)
      return result
    } catch (error) {
      attempt.reject(error)
      const retryable = retryAfterError(uid, bareModel, error)
      if (retryable && routeKey) unbindAccount(routeKey, uid)
      const willRetry = retryable && !signal?.aborted && !onlyUid && accountRotationEnabled() && uids.indexOf(uid) < uids.length - 1
      lastError = error instanceof ChatUpstreamError ? error : new ChatUpstreamError(error instanceof Error ? error.message : String(error))
      if (!willRetry) break
    } finally { attempt.finish(result) }
  }
  throw lastError ?? new Error("请求失败")
}

type ObserveUsage = (usage: Usage | undefined, finishedAt?: number) => void

const requestedChoices = (request: ChatRequest) => typeof request.n === "number" && Number.isSafeInteger(request.n) && request.n > 0 ? request.n : 1

async function forwardEvents(response: Pick<Response, "dataStream">, bareModel: string, onEvent: StreamSink | undefined,
  signal: AbortSignal, choiceCount: number, observe?: ObserveUsage): Promise<Record<string, unknown>> {
  const reader = response.dataStream.getReader()
  const decoder = new StringDecoder("utf8")
  let pending = "", frames = "", eventData: string[] = [], done = false, bytesRead = 0
  let usage: Usage | undefined
  let rawBody = ""
  let forwardingMs = 0
  const finishedChoices = new Set<number>()
  const dispatch = async () => {
    if (!eventData.length) return
    const payload = eventData.join("\n").trim()
    eventData = []
    if (payload === "[DONE]") { observe?.(usage, Date.now() - forwardingMs); done = true; return }
    let event: any
    try { event = JSON.parse(payload) } catch { throw new ChatUpstreamError("上游事件流格式错误") }
    usage = mergeUsage(usage, event.usage)
    if (event.error || event.code && event.code !== 0) {
      observe?.(usage)
      throw new ChatUpstreamError(String(event.error?.message || event.error || event.msg || "上游生成失败"), JSON.stringify(event))
    }
    for (const choice of Array.isArray(event.choices) ? event.choices : []) {
      const index = choice?.index ?? 0
      if (Number.isInteger(index) && index >= 0 && index < choiceCount && typeof choice?.finish_reason === "string" && choice.finish_reason)
        finishedChoices.add(index)
    }
    observe?.(usage, finishedChoices.size === choiceCount ? Date.now() - forwardingMs : undefined)
    frames += `data: ${JSON.stringify(event)}\n\n`
    rawBody = ""
    if (!onEvent || !Array.isArray(event.choices) || !event.choices.length) return
    // The gateway emits one consolidated usage chunk, not an interim sample on each delta.
    delete event.usage
    const writingAt = Date.now()
    await onEvent(event)
    forwardingMs += Math.max(0, Date.now() - writingAt)
  }
  const consume = async (text: string) => {
    pending += text
    while (!done) {
      const end = pending.indexOf("\n")
      if (end < 0) break
      const line = pending.slice(0, end).replace(/\r$/, "")
      pending = pending.slice(end + 1)
      if (!line) await dispatch()
      else if (line.startsWith("data:")) eventData.push(line.slice(5).trimStart())
    }
  }
  // Keep only the current read's cancellation callback, even for very long token streams.
  type ReadResult = Awaited<ReturnType<typeof reader.read>>
  let interruptRead: (() => void) | undefined
  const onAbort = () => interruptRead?.()
  signal.addEventListener("abort", onAbort)
  const read = () => new Promise<ReadResult>((resolve, reject) => {
    interruptRead = () => reject(new ClientClosedError())
    if (signal.aborted) interruptRead()
    else reader.read().then(resolve, reject)
  })
  try {
    while (!done) {
      let chunk: ReadResult
      try { chunk = await chatIO("read", signal, read) }
      catch (error) {
        if (!(error instanceof ChatTransportError) || !error.interruptedStream || finishedChoices.size !== choiceCount) throw error
        // All choices already finished. A reset while waiting for optional usage / [DONE]
        // must not invalidate the complete answer. Discard only the unfinished trailer.
        pending = ""; eventData = []
        break
      } finally { interruptRead = undefined }
      if (chunk.done) break
      const value = chunk.value
      if (!value) { throw new ChatUpstreamError("上游响应解码失败") }
      const bytes = value.toUint8Array()
      if (!bytes) { throw new ChatUpstreamError("上游响应解码失败") }
      bytesRead += bytes.length
      if (bytesRead > 12 * 1024 * 1024) throw new ChatUpstreamError("上游响应超过 12 MB")
      // This runtime's StringDecoder uses Buffer.copy for split UTF-8 sequences.
      const buffer = Buffer.from(bytes) as Uint8Array<ArrayBuffer>
      const decoded = decoder.write(buffer)
      if (!frames && !onEvent) rawBody += decoded
      await consume(decoded)
    }
    await consume(decoder.end())
    if (pending) await consume("\n")
    await dispatch()
    if (!frames && rawBody && modelLimit(rawBody)) throw new ChatUpstreamError("上游模型限流", rawBody)
    if (!done && finishedChoices.size !== choiceCount) throw new ChatTransportError("read", "连接提前结束")
    if (done) frames += "data: [DONE]\n\n"
    return aggregateSSE(frames, bareModel)
  } finally {
    signal.removeEventListener("abort", onAbort)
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
  return forwardEvents(await open(), bareModel, onEvent, signal, choiceCount, observe)
}

export async function streamChat(request: ChatRequest, onEvent: StreamSink, signal: AbortSignal): Promise<Record<string, unknown>> {
  const bareModel = validateChat(request)
  const requestId = timeOrderedId(), requestAt = Date.now()
  const session = await chatSession(request)
  const routeKey = session.routeKey ? `${request.model.startsWith("global:") ? "global" : "cn"}:${session.routeKey}` : ""
  const preferredUid = accountRotationEnabled() && routeKey ? boundAccount(routeKey) : ""
  const uids = candidates(request.model, undefined, preferredUid)
  if (!uids.length) throw new Error("没有可用账号，请检查账号启用状态、额度和模型权限")
  const choiceCount = requestedChoices(request)
  let lastError: Error | null = null
  for (const uid of uids) {
    if (signal.aborted) throw new Error("客户端连接已关闭")
    if (accountRotationEnabled() && uid !== preferredUid) lastPicked.set(request.model, uid)
    const attempt = trackAttempt(bareModel, requestId, requestAt)
    let result: Record<string, unknown> | undefined
    try {
      result = await readChatStream(() => requestChat(uid, request, bareModel, session, "main", attempt.start, signal),
        bareModel, onEvent, signal, choiceCount, attempt.observe)
      if (routeKey && accountRotationEnabled()) bindAccount(routeKey, uid)
      return result
    } catch (error) {
      attempt.reject(error)
      const retryable = retryAfterError(uid, bareModel, error)
      if (retryable && routeKey) unbindAccount(routeKey, uid)
      const willRetry = retryable && !signal.aborted && accountRotationEnabled() && uids.indexOf(uid) < uids.length - 1
      lastError = error instanceof Error ? error : new Error(String(error))
      if (!willRetry) break
    } finally { attempt.finish(result) }
  }
  throw lastError ?? new Error("请求失败")
}

