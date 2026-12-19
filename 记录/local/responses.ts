import type { ChatRequest } from "./chat"
import { responsesUsage } from "./usage"

// Scripting 内置 Agent 的自定义服务商可选 5 种接口类型，其中 openAIResponses 会请求
// POST /v1/responses（OpenAI Responses API），而不是 /v1/chat/completions。
// 这里把 Responses 请求翻译成内部 ChatRequest，再把上游 chat.completion(.chunk)
// 编码回 Responses 的 JSON / SSE 事件，使模型列表能加载的同时也能真正对话。

type Any = Record<string, unknown>

const obj = (value: unknown): Any => value && typeof value === "object" && !Array.isArray(value) ? value as Any : {}
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : []
const text = (value: unknown): string => typeof value === "string" ? value : ""

const token = (prefix: string) => `${prefix}${Math.random().toString(16).slice(2, 10)}${Date.now().toString(16).slice(-6)}`

function contentParts(content: unknown): { text: string; parts: unknown[] } {
  if (typeof content === "string") return { text: content, parts: [] }
  const texts: string[] = []
  const parts: unknown[] = []
  for (const raw of list(content)) {
    const part = obj(raw)
    const type = text(part.type)
    if (type === "input_text" || type === "output_text" || type === "text" || type === "summary_text" || type === "refusal") {
      texts.push(type === "refusal" ? text(part.refusal) : text(part.text))
      continue
    }
    if (type === "input_image" || type === "image_url" || type === "image") {
      const url = text(part.image_url) || text(obj(part.image_url).url) || text(part.url)
      if (!url) continue
      parts.push({ type: "image_url", image_url: { url } })
      continue
    }
    if (typeof part.text === "string") texts.push(part.text)
  }
  return { text: texts.join(""), parts }
}

function chatContent(content: unknown): string | unknown[] | null {
  const { text: joined, parts } = contentParts(content)
  if (!parts.length) return joined || null
  const merged: unknown[] = joined ? [{ type: "text", text: joined }, ...parts] : parts
  return merged
}

function chatTools(tools: unknown): unknown[] | undefined {
  const converted: unknown[] = []
  for (const raw of list(tools)) {
    const tool = obj(raw)
    const type = text(tool.type)
    if (type && type !== "function") continue
    const fn = obj(tool.function)
    const name = text(fn.name) || text(tool.name)
    if (!name) continue
    converted.push({
      type: "function",
      function: {
        name,
        ...(typeof (fn.description ?? tool.description) === "string" ? { description: text(fn.description ?? tool.description) } : {}),
        parameters: obj(fn.parameters ?? tool.parameters ?? { type: "object", properties: {} }),
      },
    })
  }
  return converted.length ? converted : undefined
}

function chatToolChoice(choice: unknown): unknown {
  if (typeof choice === "string") return choice
  const value = obj(choice)
  const name = text(value.name) || text(obj(value.function).name)
  return name ? { type: "function", function: { name } } : undefined
}

function chatMessages(input: unknown): unknown[] {
  const messages: Any[] = []
  if (typeof input === "string") {
    if (input) messages.push({ role: "user", content: input })
    return messages
  }
  for (const raw of list(input)) {
    const item = obj(raw)
    const type = text(item.type)
    if (type === "reasoning") continue
    if (type === "function_call") {
      const call = { id: text(item.call_id) || text(item.id) || token("call_"), type: "function", function: { name: text(item.name), arguments: text(item.arguments) || "{}" } }
      const previous = messages.at(-1)
      if (previous?.role === "assistant") {
        const toolCalls = Array.isArray(previous.tool_calls) ? previous.tool_calls : []
        messages[messages.length - 1] = { ...previous, tool_calls: [...toolCalls, call] }
      } else messages.push({ role: "assistant", content: null, tool_calls: [call] })
      continue
    }
    if (type === "function_call_output") {
      const output = item.output
      messages.push({ role: "tool", tool_call_id: text(item.call_id), content: typeof output === "string" ? output : JSON.stringify(output ?? "") })
      continue
    }
    const role = text(item.role) === "developer" ? "system" : text(item.role) || "user"
    const content = chatContent(item.content)
    if (content === null) continue
    messages.push({ role, content })
  }
  return messages
}

export function toChatRequest(request: Any, previous: unknown[] = []): { chat: ChatRequest; historyMessages: unknown[] } {
  const historyMessages = [...previous, ...chatMessages(request.input)]
  // Top-level instructions apply to this request only, unlike system/developer input messages.
  const instructions = text(request.instructions)
  const messages = instructions ? [{ role: "system", content: instructions }, ...historyMessages] : historyMessages
  const converted: ChatRequest = { model: text(request.model), messages, stream: request.stream === true }
  const passThrough = ["temperature", "top_p", "metadata", "user", "stop", "presence_penalty", "frequency_penalty", "seed", "response_format", "parallel_tool_calls", "prompt_cache_key", "conversation_id"]
  for (const key of passThrough) if (request[key] !== undefined) converted[key] = request[key]
  const maxTokens = request.max_output_tokens ?? request.max_tokens
  if (typeof maxTokens === "number") converted.max_tokens = maxTokens
  const tools = chatTools(request.tools)
  if (tools) converted.tools = tools
  const toolChoice = chatToolChoice(request.tool_choice)
  if (toolChoice !== undefined) converted.tool_choice = toolChoice
  const effort = text(obj(request.reasoning).effort) || text(request.reasoning_effort)
  if (effort) converted.reasoning_effort = effort
  const format = obj(obj(request.text).format)
  if (text(format.type) === "json_object") converted.response_format = { type: "json_object" }
  return { chat: converted, historyMessages }
}

function messageItem(id: string, value: string): Any {
  return { id, type: "message", status: "completed", role: "assistant", content: [{ type: "output_text", text: value, annotations: [] }] }
}

export function responsesFromChat(result: Any, model: string): Any {
  const choice = obj(list(result.choices)[0])
  const message = obj(choice.message)
  const answer = text(message.content)
  const reasoning = text(message.reasoning_content)
  const calls = list(message.tool_calls)
  const output: Any[] = []
  if (reasoning) output.push({ id: token("rs_"), type: "reasoning", summary: [{ type: "summary_text", text: reasoning }] })
  if (answer || !calls.length) output.push(messageItem(token("msg_"), answer))
  for (const raw of calls) {
    const call = obj(raw)
    const fn = obj(call.function)
    output.push({ id: token("fc_"), type: "function_call", status: "completed", call_id: text(call.id) || token("call_"), name: text(fn.name), arguments: text(fn.arguments) || "{}" })
  }
  return {
    id: token("resp_"), object: "response", created_at: Math.floor(Date.now() / 1000), status: "completed",
    model, output, output_text: answer, error: null, incomplete_details: null, usage: responsesUsage(result.usage),
  }
}

type StreamEvent = { name: string; data: Any }

type PendingCall = { id: string; callId: string; name: string; args: string; output: number; open: boolean }

// Scripting 的 Responses 客户端多轮对话时只发增量 input 并带 previous_response_id，
// 所以需要把每次回答对应的消息历史留在实例内（与 chatRouting 的绑定同为进程级缓存）。
const history = new Map<string, { messages: unknown[]; touchedAt: number }>()
const stored = new Map<string, { value: Any; touchedAt: number }>()
const HISTORY_TTL = 30 * 60_000
const MAX_HISTORY = 256

/** 保存可回查的响应对象，供客户端 GET /v1/responses/{id} 使用。 */
export function storeResponse(id: string, value: Any): void {
  if (!id) return
  const now = Date.now()
  if (stored.size >= MAX_HISTORY) {
    for (const [key, entry] of stored) if (now - entry.touchedAt > HISTORY_TTL) stored.delete(key)
    if (stored.size >= MAX_HISTORY) stored.delete(stored.keys().next().value!)
  }
  stored.set(id, { value, touchedAt: now })
}

export function storedResponse(id: string): Any | null {
  const entry = stored.get(id)
  if (!entry) return null
  if (Date.now() - entry.touchedAt > HISTORY_TTL) { stored.delete(id); return null }
  return entry.value
}

export function previousMessages(id: string): unknown[] {
  if (!id) return []
  const entry = history.get(id)
  if (!entry) return []
  if (Date.now() - entry.touchedAt > HISTORY_TTL) { history.delete(id); return [] }
  entry.touchedAt = Date.now()
  history.delete(id); history.set(id, entry)
  return entry.messages
}

function rememberTurn(responseId: string, messages: unknown[], answer: Any): void {
  const next = [...messages]
  const content = text(answer.content)
  const calls = list(answer.tool_calls)
  if (content || calls.length) next.push({ role: "assistant", content: content || null, ...(calls.length ? { tool_calls: calls } : {}) })
  if (history.size >= MAX_HISTORY) {
    const now = Date.now()
    for (const [key, entry] of history) if (now - entry.touchedAt > HISTORY_TTL) history.delete(key)
    if (history.size >= MAX_HISTORY) history.delete(history.keys().next().value!)
  }
  history.set(responseId, { messages: next, touchedAt: Date.now() })
}

/** 保存可续接的输入与回答，不含本轮顶层 instructions。 */
export function rememberResponse(responseId: string, historyMessages: unknown[], result: Any): void {
  rememberTurn(responseId, historyMessages, obj(obj(list(result.choices)[0]).message))
}

export class ResponsesStream {
  private readonly id = token("resp_")
  private readonly createdAt = Math.floor(Date.now() / 1000)
  private sequence = 0
  private outputIndex = 0
  private messageId = ""
  private messageOutput = -1
  private messageOpen = false
  private answer = ""
  private readonly calls = new Map<number, PendingCall>()
  private settled = false
  private pending: StreamEvent[] = []

  constructor(private readonly model: string, private readonly historyMessages: unknown[] = []) {}

  get responseId() { return this.id }

  private push(name: string, data: Any) {
    this.pending.push({ name, data: { type: name, sequence_number: this.sequence++, ...data } })
  }

  private envelope(status: string, extra: Any = {}): Any {
    return { id: this.id, object: "response", created_at: this.createdAt, status, model: this.model, output: [], error: null, incomplete_details: null, ...extra }
  }

  private drain(): StreamEvent[] {
    const out = this.pending
    this.pending = []
    return out
  }

  start(): StreamEvent[] {
    this.push("response.created", { response: this.envelope("in_progress") })
    this.push("response.in_progress", { response: this.envelope("in_progress") })
    return this.drain()
  }

  private openMessage() {
    if (this.messageOpen) return
    this.messageOpen = true
    this.messageId = token("msg_")
    this.messageOutput = this.outputIndex++
    this.push("response.output_item.added", { output_index: this.messageOutput, item: { id: this.messageId, type: "message", status: "in_progress", role: "assistant", content: [] } })
    this.push("response.content_part.added", { item_id: this.messageId, output_index: this.messageOutput, content_index: 0, part: { type: "output_text", text: "", annotations: [] } })
  }

  private openCall(index: number): PendingCall {
    const existing = this.calls.get(index)
    if (existing) return existing
    const call: PendingCall = { id: token("fc_"), callId: token("call_"), name: "", args: "", output: this.outputIndex++, open: true }
    this.calls.set(index, call)
    return call
  }

  delta(raw: unknown): StreamEvent[] {
    const event = obj(raw)
    const delta = obj(obj(list(event.choices)[0]).delta)
    if (typeof delta.content === "string" && delta.content) {
      this.openMessage()
      this.answer += delta.content
      this.push("response.output_text.delta", { item_id: this.messageId, output_index: this.messageOutput, content_index: 0, delta: delta.content, logprobs: [] })
    }
    for (const raw of list(delta.tool_calls)) {
      const part = obj(raw)
      const index = Number.isInteger(part.index) ? Number(part.index) : 0
      const call = this.openCall(index)
      if (part.id) call.callId = text(part.id)
      const fn = obj(part.function)
      if (typeof fn.name === "string" && fn.name) call.name += fn.name
      if (typeof fn.arguments === "string" && fn.arguments) call.args += fn.arguments
      // 名字与首个参数片段可能在同一个分块里到达，因此先累积、再统一决定何时开场。
      if (call.open && (call.name || call.args)) {
        call.open = false
        this.push("response.output_item.added", { output_index: call.output, item: { id: call.id, type: "function_call", status: "in_progress", call_id: call.callId, name: call.name, arguments: "" } })
      }
      if (typeof fn.arguments === "string" && fn.arguments)
        this.push("response.function_call_arguments.delta", { item_id: call.id, output_index: call.output, delta: fn.arguments })
    }
    return this.drain()
  }

  private closeMessage() {
    if (!this.messageOpen) return
    this.messageOpen = false
    const item = messageItem(this.messageId, this.answer)
    this.push("response.output_text.done", { item_id: this.messageId, output_index: this.messageOutput, content_index: 0, text: this.answer, logprobs: [] })
    this.push("response.content_part.done", { item_id: this.messageId, output_index: this.messageOutput, content_index: 0, part: { type: "output_text", text: this.answer, annotations: [] } })
    this.push("response.output_item.done", { output_index: this.messageOutput, item })
  }

  private closeCall(call: PendingCall) {
    if (call.open) {
      call.open = false
      this.push("response.output_item.added", { output_index: call.output, item: { id: call.id, type: "function_call", status: "in_progress", call_id: call.callId, name: call.name, arguments: "" } })
    }
    this.push("response.function_call_arguments.done", { item_id: call.id, output_index: call.output, arguments: call.args || "{}" })
    this.push("response.output_item.done", { output_index: call.output, item: { id: call.id, type: "function_call", status: "completed", call_id: call.callId, name: call.name, arguments: call.args || "{}" } })
  }

  private output(): Any[] {
    const items: { index: number; item: Any }[] = []
    if (this.messageId) items.push({ index: this.messageOutput, item: messageItem(this.messageId, this.answer) })
    for (const call of this.calls.values())
      items.push({ index: call.output, item: { id: call.id, type: "function_call", status: "completed", call_id: call.callId, name: call.name, arguments: call.args || "{}" } })
    // output 的顺序必须与各事件里的 output_index 一致，客户端按下标定位条目。
    return items.sort((a, b) => a.index - b.index).map(entry => entry.item)
  }

  finish(usage?: unknown): StreamEvent[] {
    if (this.settled) return []
    this.settled = true
    this.closeMessage()
    const calls = [...this.calls.values()].sort((a, b) => a.output - b.output)
    for (const call of calls) this.closeCall(call)
    rememberTurn(this.id, this.historyMessages, {
      content: this.answer,
      tool_calls: calls.map(call => ({ id: call.callId, type: "function", function: { name: call.name, arguments: call.args || "{}" } })),
    })
    const response = { ...this.envelope("completed"), output: this.output(), usage: responsesUsage(usage) }
    storeResponse(this.id, response)
    this.push("response.completed", { response })
    return this.drain()
  }

  private rememberInterrupted(status: "cancelled" | "failed", error: Any | null): void {
    // Keep original input plus delivered text for previous_response_id continuation.
    // An interrupted tool call may contain invalid/partial JSON: never replay it.
    rememberTurn(this.id, this.historyMessages, { content: this.answer })
    const output = this.messageId ? [{ ...messageItem(this.messageId, this.answer), status: "incomplete" }] : []
    storeResponse(this.id, { ...this.envelope(status), output, error, usage: null })
  }

  cancel(): void {
    if (this.settled) return
    this.settled = true
    this.rememberInterrupted("cancelled", null)
  }

  fail(message: string, code = "server_error"): StreamEvent[] {
    if (this.settled) return []
    this.settled = true
    const error = { code, message }
    this.rememberInterrupted("failed", error)
    this.push("response.failed", { response: { ...this.envelope("failed"), error } })
    return this.drain()
  }
}
