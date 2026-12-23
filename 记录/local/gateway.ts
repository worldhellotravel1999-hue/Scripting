import { ChatUpstreamError, completeChat, streamChatBatch, type ChatRequest } from "./chat"
import { previousMessages, rememberResponse, responsesFromChat, ResponsesStream, storeResponse, storedResponse, toChatRequest } from "./responses"
import { accountRotationEnabled, accounts, addressHost, apiModels, fixedAccountUid, listenPort, modelCatalog, modelCatalogNeedsRefresh, serviceEnabled, setAllAccountsEnabled, setServiceEnabled } from "./store"
import { refreshModelCatalog, timeOrderedId } from "./upstream"
import { endServiceActivity, resetServiceActivityDismissed, serviceActivityDismissed, serviceActivityReason, showServiceActivity } from "./serviceActivity"
import { clearPendingStop, pendingStopId } from "./serviceControl"
import { HttpReply, RawHttpServer, type HttpInput } from "./rawHttp"
import { chatUsageChunk } from "./usage"

const LAN = "wb2api.local.lan"
let server: RawHttpServer | null = null
let runId: string | null = null
let starting: Promise<void> | null = null
let stopping: Promise<void> | null = null
let refreshingBackground: Promise<void> | null = null
let keptAlive = false
let activityActive = false
let backgroundIssue = ""
let activityIssue = ""
let lastError = ""
const listeners = new Set<() => void>()
const notify = () => {
  for (const listener of [...listeners]) {
    try { listener() }
    catch (error) { console.warn("HTTP 服务状态通知失败", error) }
  }
}
let globalSwitchQueue: Promise<void> = Promise.resolve()

// Explicit user choice only; internal restarts and lifecycle cleanup use start/stopGateway.
export function setGlobalServiceEnabled(enabled: boolean): Promise<void> {
  const action = globalSwitchQueue.then(async () => {
    let authorizationError: unknown = null
    try { setAllAccountsEnabled(enabled); notify() } catch (error) { authorizationError = error }
    if (enabled && authorizationError) throw authorizationError
    let gatewayError: unknown = null
    try { if (enabled) await startGateway(); else await stopGateway() } catch (error) { gatewayError = error }
    if (authorizationError && gatewayError) throw new Error(`账号授权更新失败：${String(authorizationError)}；HTTP 服务停止失败：${String(gatewayError)}`)
    if (authorizationError) throw authorizationError
    if (gatewayError) throw gatewayError
  })
  globalSwitchQueue = action.catch(() => {})
  return action
}

let catalogRefresh: Promise<unknown> | null = null
export function ensureModelCatalog(): Promise<unknown> {
  if (!catalogRefresh) catalogRefresh = refreshModelCatalog().finally(() => { catalogRefresh = null })
  return catalogRefresh
}

export function subscribeGateway(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

let lanCache: boolean | null = null
export function lanEnabled(): boolean {
  if (lanCache !== null) return lanCache
  return lanCache = Storage.get<boolean>(LAN) === true
}
export function setLanEnabled(value: boolean) {
  if (!Storage.set(LAN, value)) throw new Error("局域网设置保存失败")
  // Storage 回盘是异步的，界面必须立刻反映出用户刚选的开关，否则收起再展开会读回旧值。
  lanCache = value
  server?.setLan(value)
  if (server?.running) void refreshBackgroundService()
  notify()
}

export function serviceDefaultHost(): string {
  if (!lanEnabled()) return "127.0.0.1"
  const interfaces = Device.networkInterfaces()
  const addresses = Object.entries(interfaces).flatMap(([name, items]) => items.filter(item => item.family === "IPv4" && !item.isInternal).map(item => ({ name, address: item.address })))
  return addresses.find(item => item.name === "en0")?.address ?? addresses[0]?.address ?? "<本机局域网 IP>"
}

export function serviceAddress(): string {
  return `http://${addressHost(serviceDefaultHost())}:${gatewayState().port}`
}

export function gatewayState() {
  return { running: server?.running === true, port: server?.port ?? listenPort(), lan: lanEnabled(), keptAlive, activityActive, backgroundIssue, activityIssue, lastError }
}

export function currentServiceRunId(): string | null { return server?.running ? runId : null }

const serviceActivityState = (active: boolean) => ({ runId: runId ?? "", port: server?.port ?? listenPort(), lan: lanEnabled(), keptAlive: active })

async function refreshBackgroundService(): Promise<void> {
  if (refreshingBackground) return refreshingBackground
  const action = updateBackgroundService()
  refreshingBackground = action
  try { await action } finally { refreshingBackground = null }
}

type BackgroundKeeperState = Awaited<ReturnType<typeof BackgroundKeeper.getState>>

// isActive describes app-wide audio, not this script's request. Use the script's own audio mode.
export function resolveBackgroundService(state: BackgroundKeeperState) {
  const audio = state.modeStates.audio
  const holdsAudio = state.requested && (state.requestedMode === "audio" || state.requestedMode === "audioAndLocation")
  const active = holdsAudio && state.activeModes.includes("audio") && audio.status === "active"
  const starting = holdsAudio && audio.status === "starting"
  if (active || starting) return { keptAlive: true, backgroundIssue: "" }
  const failure = audio.lastFailure?.trim() || state.lastFailure?.trim() || ""
  const backgroundIssue = failure || (audio.status === "interrupted" ? "后台保活已中断"
    : audio.status === "unavailable" ? "不支持后台保活" : "后台保活未开启")
  return { keptAlive: false, backgroundIssue }
}

async function updateBackgroundService(): Promise<void> {
  if (!server?.running) return
  try {
    await BackgroundKeeper.keepAlive()
    const status = resolveBackgroundService(await BackgroundKeeper.getState())
    keptAlive = status.keptAlive
    backgroundIssue = status.backgroundIssue
  } catch (error) {
    keptAlive = false
    backgroundIssue = error instanceof Error ? error.message : String(error)
  }
  try {
    activityActive = await showServiceActivity(serviceActivityState(keptAlive))
    activityIssue = !keptAlive || activityActive ? "" : serviceActivityDismissed()
      ? "实时活动已关闭"
      : serviceActivityReason() || "实时活动未开启"
  } catch (error) {
    activityActive = false
    activityIssue = error instanceof Error ? error.message : String(error)
  }
  notify()
}

const errorBody = (status: number, message: string) => ({
  error: {
    message,
    type: status === 401 ? "authentication_error" : status === 429 ? "rate_limit_error" : status >= 500 ? "api_error" : "invalid_request_error",
    ...(status === 429 ? { code: "rate_limit_exceeded" } : status === 401 ? { code: "authentication_error" } : {}),
  },
})

function errorStatus(error: unknown, message: string): number {
  if (message.includes("没有可用账号")) return 503
  if (error instanceof ChatUpstreamError) {
    if (error.status === 429) return 429
    if (error.status === 401) return 401
    return 502
  }
  return 400
}

function responsesErrorCode(error: unknown): string {
  if (error instanceof ChatUpstreamError) {
    if (error.status === 429) return "rate_limit_exceeded"
    if (error.status === 401) return "authentication_error"
  }
  return "server_error"
}

// 客户端常把 Base URL 填成 .../v1 后仍自行拼接 /v1/chat/completions，或带上尾斜杠、重复斜杠。
// 这些都应落到同一路由，而不是回 404，否则只会看到“路径不存在”却无从判断原因。
function routePath(raw: string): string {
  let path = raw.replace(/\/{2,}/g, "/")
  if (path.length > 1) path = path.replace(/\/+$/, "")
  path = path.replace(/^(?:\/v1){2,}(?=\/)/, "/v1")
  if (path === "/chat/completions" || path === "/models" || path === "/responses" || path.startsWith("/responses/")) path = `/v1${path}`
  return path
}

// Scripting 内置 Agent 在服务商类型选 openAIResponses 时只发 POST /v1/responses。
// 这里把 Responses 请求翻译成内部 chat 请求，再把结果编码回 Responses 格式，
// 让「能加载模型」的服务商也能真正对话。
async function withSseHeartbeat<T>(reply: HttpReply, task: () => Promise<T>): Promise<T> {
  await reply.startEvents()
  const heartbeat = setInterval(() => {
    if (!reply.signal.aborted) void reply.comment().catch(() => {})
  }, 10_000)
  try { return await task() }
  finally { clearInterval(heartbeat) }
}

async function handleResponses(request: HttpInput, reply: HttpReply, payload: Record<string, unknown>): Promise<void> {
  const previous = previousMessages(typeof payload.previous_response_id === "string" ? payload.previous_response_id : "")
  const { chat: converted, historyMessages } = toChatRequest(payload, previous)
  const model = typeof payload.model === "string" ? payload.model : ""
  if (payload.stream === true) {
    const encoder = new ResponsesStream(model, historyMessages)
    try {
      await withSseHeartbeat(reply, async () => {
        await reply.namedEvents(encoder.start())
        const result = await streamChatBatch(converted, async events => {
          const items = events.flatMap(event => encoder.delta(event))
          if (items.length) await reply.namedEvents(items)
        }, reply.signal)
        await reply.namedEvents(encoder.finish(result.usage))
      })
    } catch (error) {
      if (!reply.signal.aborted) {
        const message = error instanceof Error ? error.message : String(error)
        await reply.namedEvents(encoder.fail(message, responsesErrorCode(error))).catch(() => {})
      }
    } finally { encoder.cancel() }
    await reply.endEvents(false)
    return
  }
  const result = await completeChat(converted, undefined, "main", reply.signal)
  const response = responsesFromChat(result, model)
  rememberResponse(String(response.id), historyMessages, result)
  storeResponse(String(response.id), response)
  return reply.json(200, response)
}

async function handleApi(request: HttpInput, reply: HttpReply): Promise<void> {
  const path = routePath(request.path)
  if (path === "/healthz") {
    if (request.method !== "GET") return reply.json(405, errorBody(405, "仅支持 GET"))
    return reply.json(200, { ok: true, service: "WorkFree", port: server?.port ?? listenPort(), runId })
  }
  if (path === "/v1/models") {
    if (request.method !== "GET") return reply.json(405, errorBody(405, "仅支持 GET"))
    try {
      if (accounts().some(item => item.enabled !== false) && modelCatalogNeedsRefresh()) {
        try { await ensureModelCatalog() }
        catch (error) { if (!modelCatalog().length) throw error }
      }
      const data = apiModels(accountRotationEnabled() ? undefined : fixedAccountUid())
      return reply.json(200, { object: "list", data })
    } catch (error) { return reply.json(502, errorBody(502, error instanceof Error ? error.message : String(error))) }
  }
  if (path !== "/v1/chat/completions" && path !== "/v1/responses" && !path.startsWith("/v1/responses/")) {
    const shown = request.path.length > 120 ? `${request.path.slice(0, 120)}…` : request.path
    return reply.json(404, errorBody(404, `路径不存在：${request.method} ${shown}；可用接口：GET /v1/models、POST /v1/chat/completions、POST /v1/responses`))
  }
  // 部分客户端在流式结束后会回查已保存的响应对象。
  const lookup = path.startsWith("/v1/responses/") ? path.slice("/v1/responses/".length) : ""
  if (lookup) {
    if (request.method !== "GET") return reply.json(405, errorBody(405, "仅支持 GET"))
    const response = storedResponse(lookup)
    if (!response) return reply.json(404, errorBody(404, `找不到响应 ${lookup.slice(0, 60)}；该记录仅保存在当前脚本实例内及最近 30 分钟内`))
    return reply.json(200, response)
  }
  if (request.method !== "POST") return reply.json(405, errorBody(405, "仅支持 POST"))
  let payload: ChatRequest
  try { payload = JSON.parse(request.body) as ChatRequest }
  catch { return reply.json(400, errorBody(400, "请求体不是有效 JSON")) }
  if (path === "/v1/responses") {
    try { return await handleResponses(request, reply, payload as unknown as Record<string, unknown>) }
    catch (error) {
      if (reply.signal.aborted) return
      const message = error instanceof Error ? error.message : String(error)
      const status = errorStatus(error, message)
      return reply.json(status, errorBody(status, message))
    }
  }
  try {
    if (payload.stream === true) {
      await withSseHeartbeat(reply, async () => {
        const includeUsage = (payload.stream_options as { include_usage?: boolean } | undefined)?.include_usage === true
        const result = await streamChatBatch(
          payload,
          events => reply.events(includeUsage ? events.map(event => ({ ...event, usage: null })) : events),
          reply.signal,
        )
        const usage = chatUsageChunk(result, includeUsage)
        if (usage) await reply.event(usage)
      })
      await reply.endEvents()
    } else await reply.json(200, await completeChat(payload, undefined, "main", reply.signal))
  } catch (error) {
    if (reply.signal.aborted) return
    const message = error instanceof Error ? error.message : String(error)
    const status = errorStatus(error, message)
    if (reply.headersSent) {
      await reply.event(errorBody(status, message))
      await reply.endEvents()
    } else {
      await reply.json(status, errorBody(status, message))
    }
  }
}

export async function startGateway(): Promise<void> {
  if (stopping) await stopping
  if (starting) return starting
  if (server?.running) return
  const pending = pendingStopId()
  if (pending) clearPendingStop(pending)
  const action = openGateway()
  starting = action
  try { await action } finally { starting = null }
}

async function openGateway(): Promise<void> {
  const next = new RawHttpServer(handleApi)
  const port = listenPort()
  try { await next.start(port, lanEnabled()) }
  catch (error) {
    lastError = `端口 ${port}：${error instanceof Error ? error.message : String(error)}`
    notify()
    throw new Error(`HTTP 服务启动失败：${lastError}`)
  }
  try { setServiceEnabled(true) }
  catch (error) { await next.stop(); throw error }
  server = next
  runId = timeOrderedId()
  lastError = ""
  resetServiceActivityDismissed()
  await refreshBackgroundService()
}

export async function stopGateway(): Promise<void> {
  if (stopping) return stopping
  const action = closeGateway()
  stopping = action
  try { await action } finally { stopping = null }
}

async function closeGateway(): Promise<void> {
  if (starting) { try { await starting } catch { } }
  if (refreshingBackground) { try { await refreshingBackground } catch { } }
  let settingsError: unknown = null
  try { setServiceEnabled(false) } catch (error) { settingsError = error }
  const finalState = serviceActivityState(false)
  try { await server?.stop() }
  finally {
    server = null
    try {
      activityIssue = await endServiceActivity(finalState) ? "" : "实时活动未结束"
    } catch (error) { activityIssue = error instanceof Error ? error.message : String(error) }
    try { await BackgroundKeeper.stopKeepAlive() }
    catch (error) { backgroundIssue = error instanceof Error ? error.message : String(error) }
    keptAlive = false
    activityActive = false
    runId = null
    notify()
    if (activityIssue) throw new Error(activityIssue)
    if (settingsError) throw settingsError
  }
}

export async function restoreGateway(): Promise<void> {
  if (stopping) { try { await stopping } catch { }; return }
  const pending = pendingStopId()
  if (pending) {
    try {
      if (server?.running) await stopGateway()
      else setServiceEnabled(false)
      clearPendingStop(pending)
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
      notify()
      return
    }
  }
  if (!serviceEnabled()) {
    if (server?.running || keptAlive) {
      try { await stopGateway() }
      catch (error) { activityIssue = error instanceof Error ? error.message : String(error); notify() }
      return
    }
    try { activityIssue = await endServiceActivity(serviceActivityState(false)) ? "" : "实时活动未结束" }
    catch (error) { activityIssue = error instanceof Error ? error.message : String(error) }
    notify()
    return
  }
  try {
    if (server?.running) await refreshBackgroundService()
    else await startGateway()
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error)
    try { await endServiceActivity(serviceActivityState(false)) } catch { }
    notify()
  }
}
