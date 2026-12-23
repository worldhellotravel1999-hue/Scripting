export class ChatUpstreamError extends Error {
  constructor(
    message: string,
    readonly detail = message,
    readonly status?: number,
    readonly initialRejection = false,
    readonly retryAfterMs?: number,
  ) { super(message) }
}

export function parseRetryAfterMs(header: string | null | undefined): number | undefined {
  if (!header) return undefined
  const value = header.trim()
  if (!value) return undefined
  if (/^\d+(?:\.\d+)?$/.test(value)) {
    const ms = Math.round(Number(value) * 1000)
    return Number.isFinite(ms) && ms > 0 ? ms : undefined
  }
  const at = Date.parse(value)
  if (Number.isFinite(at)) {
    const ms = at - Date.now()
    return ms > 0 ? ms : undefined
  }
  return undefined
}

// Initial HTTP rejections (before any SSE frame is emitted) and pre-stream gateway/connect
// failures can safely fail over to another healthy account in rotation mode.
export function canSwitchAfterRejection(error: ChatUpstreamError, explicitQuotaOrModelLimit: boolean): boolean {
  if (error instanceof ChatTransportError) {
    return (error.phase === "credential" || error.phase === "connect") && error.reason !== "被中止"
  }
  const status = error.status ?? 0
  return error.initialRejection && (status === 429 || status === 402 || status >= 500 ||
    (status === 400 || status === 403) && explicitQuotaOrModelLimit)
}

export function isTransientPreStreamError(error: unknown): boolean {
  if (error instanceof ChatTransportError) {
    return (error.phase === "credential" || error.phase === "connect") && (error.reason === "网络连接中断" || error.reason === "超时")
  }
  if (error instanceof ChatUpstreamError && error.initialRejection) {
    const s = error.status ?? 0
    return s === 502 || s === 503 || s === 504 || s === 520 || s === 524
  }
  return false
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
  constructor(readonly phase: Phase, readonly reason: TransportReason, status?: number, readonly beforeWrite = false) {
    const stage = phase === "credential" ? "检查账号凭据" : phase === "connect" ? "等待上游响应头" : status ? `读取上游 HTTP ${status} 错误响应` : "读取上游回复"
    super(`${stage}时${reason}。`, undefined, status, phase !== "read")
    this.name = "ChatTransportError"
  }

  get interruptedStream(): boolean {
    return this.phase === "read" && this.status == null && (this.reason === "网络连接中断" || this.reason === "连接提前结束")
  }
}

type Cancellation = {
  readonly aborted: boolean
  addEventListener?(type: "abort", listener: () => void): void
  removeEventListener?(type: "abort", listener: () => void): void
}

/** Abort-aware sleep used for transient 429/5xx backoff and per-account pacing. */
export function sleepWithSignal(ms: number, signal?: Cancellation): Promise<void> {
  if (ms <= 0) return signal?.aborted ? Promise.reject(new ClientClosedError()) : Promise.resolve()
  if (signal?.aborted) return Promise.reject(new ClientClosedError())
  return new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    function onAbort() {
      if (timer !== undefined) clearTimeout(timer)
      signal?.removeEventListener?.("abort", onAbort)
      reject(new ClientClosedError())
    }
    signal?.addEventListener?.("abort", onAbort)
    timer = setTimeout(() => {
      signal?.removeEventListener?.("abort", onAbort)
      resolve()
    }, ms)
  })
}

/** Classify only I/O failures; cancellation must not wait for shared renewal or native callbacks. */
export async function chatIO<T>(phase: Phase, signal: Cancellation | undefined, action: () => Promise<T>, status?: number): Promise<T> {
  if (signal?.aborted) throw new ClientClosedError()
  let onAbort: (() => void) | undefined
  try {
    const result = !signal?.addEventListener ? await action() : await new Promise<T>((resolve, reject) => {
      onAbort = () => reject(new ClientClosedError())
      signal.addEventListener!("abort", onAbort)
      if (signal.aborted) { onAbort(); return }
      // Both handlers remain attached if abort wins, so a late native rejection is consumed.
      try { action().then(resolve, reject) } catch (error) { reject(error) }
    })
    if (signal?.aborted) throw new ClientClosedError()
    return result
  } catch (error) {
    if (signal?.aborted) throw new ClientClosedError()
    const beforeWrite = !!(error && typeof error === "object" && (error as { beforeWrite?: boolean }).beforeWrite)
    const reason = transportReason(error)
    if (reason) throw new ChatTransportError(phase, reason, status, beforeWrite)
    throw error
  } finally {
    if (onAbort) signal?.removeEventListener?.("abort", onAbort)
  }
}
