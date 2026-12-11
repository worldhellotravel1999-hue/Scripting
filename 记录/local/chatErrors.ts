export class ChatUpstreamError extends Error {
  constructor(message: string, readonly detail = message, readonly status?: number, readonly initialRejection = false) { super(message) }
}

// An SSE error or a 5xx can occur after generation began, so neither authorizes a replay.
export function canSwitchAfterRejection(error: ChatUpstreamError, explicitQuotaOrModelLimit: boolean): boolean {
  const status = error.status ?? 0
  return error.initialRejection && (status === 429 || status === 402 ||
    (status === 400 || status === 403) && explicitQuotaOrModelLimit)
}

export class ClientClosedError extends Error {
  constructor() { super("客户端连接已关闭") }
}

type Phase = "credential" | "connect" | "read"
type TransportReason = "超时" | "被中止" | "网络连接中断" | "连接提前结束"
function transportReason(error: unknown): TransportReason | undefined {
  const value = error && typeof error === "object" ? error as { status?: unknown; name?: unknown; code?: unknown; message?: unknown } : {}
  // 鉴权路径也会抛带 HTTP 状态的业务错误，不能根据其正文判断网络状态。
  if (typeof value.status === "number") return
  const message = typeof value.message === "string" ? value.message : typeof error === "string" ? error : ""
  const code = String(value.code ?? message.match(/NSURLErrorDomain\s+Code=(-?\d+)/i)?.[1] ?? "")
  if (code === "-1001" || code === "ETIMEDOUT" || value.name === "TimeoutError" || /timed?\s*out|请求超时/i.test(message)) return "超时"
  if (value.name === "AbortError" || code === "-999" || /^(?:the (?:request|operation) was )?cancel(?:l)?ed\.?$/i.test(message)) return "被中止"
  if (/^(?:-100[34569]|ECONNRESET|ENETUNREACH|ENETDOWN|EHOSTUNREACH|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|EPIPE)$/.test(code) ||
    /网络连接已(?:中断|丢失)|未连接到互联网|似乎已断开与互联网的连接|网络不可用|network (?:connection was lost|request failed|is unreachable)|internet connection appears to be offline|failed to fetch|load failed|connection reset|socket hang up/i.test(message)) return "网络连接中断"
}

export class ChatTransportError extends ChatUpstreamError {
  constructor(readonly phase: Phase, readonly reason: TransportReason, status?: number) {
    const stage = phase === "credential" ? "检查账号凭据" : phase === "connect" ? "等待上游响应头" : status ? `读取上游 HTTP ${status} 错误响应` : "读取上游回复"
    super(`${stage}时${reason}。`, undefined, status)
    this.name = "ChatTransportError"
  }

  get interruptedStream(): boolean {
    return this.phase === "read" && this.status == null && (this.reason === "网络连接中断" || this.reason === "连接提前结束")
  }
}

/** 只包住凭据获取、fetch 或一次读取，不把解析、业务错误或客户端写入归为断网。 */
export async function chatIO<T>(phase: Phase, signal: { readonly aborted: boolean } | undefined, action: () => Promise<T>, status?: number): Promise<T> {
  if (signal?.aborted) throw new ClientClosedError()
  try {
    const result = await action()
    if (signal?.aborted) throw new ClientClosedError()
    return result
  } catch (error) {
    if (signal?.aborted) throw new ClientClosedError()
    const reason = transportReason(error)
    if (reason) throw new ChatTransportError(phase, reason, status)
    throw error
  }
}
