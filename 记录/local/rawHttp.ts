import { createServer, type Server, type Socket } from "node:net"
import { AbortController } from "scripting"

const MAX_BODY = 8 * 1024 * 1024
const MAX_WIRE_BODY = MAX_BODY + 64 * 1024
const MAX_HEADERS = 16 * 1024
const HEADER_END = "\r\n\r\n"
const CHUNK_PAGE = 16 * 1024
const MAX_CONCURRENT_PEERS = 64
const REQUEST_IDLE_TIMEOUT = 60_000
const RESPONSE_IDLE_TIMEOUT = 610_000
const INTERFACE_CACHE_TTL_MS = 10_000
const CRLF_BYTES = new Uint8Array([13, 10])
const utf8Encoder = new TextEncoder()
let interfaceIpsCache: { cachedAt: number; ips: Set<string> } | null = null

function quietly(action: () => void) {
  try { action() } catch { }
}

function normalizeIp(address: string | undefined): string {
  if (!address) return ""
  const trimmed = address.trim().split("%", 1)[0].toLowerCase()
  return trimmed.startsWith("::ffff:") ? trimmed.slice(7) : trimmed
}

function ownInterfaceIps(): Set<string> {
  const now = Date.now()
  if (interfaceIpsCache && now - interfaceIpsCache.cachedAt < INTERFACE_CACHE_TTL_MS) {
    return interfaceIpsCache.ips
  }
  const ips = new Set<string>(["127.0.0.1", "::1", "0:0:0:0:0:0:0:1"])
  try {
    if (typeof Device !== "undefined" && typeof Device.networkInterfaces === "function") {
      for (const items of Object.values(Device.networkInterfaces() ?? {})) {
        for (const item of Array.isArray(items) ? items : []) {
          const normalized = normalizeIp(item?.address)
          if (normalized) ips.add(normalized)
        }
      }
    }
  } catch { /* Ignore if Device API is unavailable in offline tests. */ }
  interfaceIpsCache = { cachedAt: now, ips }
  return ips
}

function isLocalPeer(socket: Socket): boolean {
  const remote = normalizeIp(socket.remoteAddress)
  if (!remote) return true
  if (remote === "::1" || remote === "0:0:0:0:0:0:0:1" || remote.startsWith("127.")) return true
  const local = normalizeIp(socket.localAddress)
  if (local && local !== "0.0.0.0" && local !== "::" && remote === local) return true
  return ownInterfaceIps().has(remote)
}

function normalizeRequestPath(target: string): string {
  if (target.startsWith("/")) return target.split("?", 1)[0]
  if (target === "*") return "*"
  try {
    const parsed = new URL(target)
    return parsed.pathname || "/"
  } catch {
    return ""
  }
}

const CORS_HEADERS = "Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: *\r\n"

export type HttpInput = { method: string; path: string; body: string }

export class HttpReply {
  private sent = false
  private ended = false
  private writing: Promise<void> = Promise.resolve()
  private eventsMode = false
  private peerEnded = false
  private probing = false
  private probeTimer: ReturnType<typeof setTimeout> | undefined
  readonly controller = new AbortController()
  constructor(private readonly socket: Socket) {
    const abort = () => {
      if (this.probeTimer !== undefined) clearTimeout(this.probeTimer)
      quietly(() => this.controller.abort())
    }
    socket.on("close", abort)
    socket.on("error", () => this.destroy())
    socket.on("end", () => { this.peerEnded = true; this.probeClient() })
  }

  // FIN can be either a valid request half-close or a cancelled HTTP stream. SSE
  // comments probe the receive side without terminating a legitimate half-open client.
  private probeClient() {
    if (!this.peerEnded || !this.eventsMode || this.ended || this.signal.aborted || this.probing) return
    this.probing = true
    void this.comment().then(() => {
      if (!this.ended && !this.signal.aborted) this.probeTimer = setTimeout(() => {
        this.probeTimer = undefined
        if (!this.ended && !this.signal.aborted) void this.comment().catch(() => this.destroy())
      }, 250)
    }, () => this.destroy())
  }

  private closeSocket() {
    if (this.probeTimer !== undefined) clearTimeout(this.probeTimer)
    quietly(() => { if (!this.socket.destroyed) this.socket.end() })
  }

  destroy() {
    if (this.probeTimer !== undefined) clearTimeout(this.probeTimer)
    // Native close/write callbacks may arrive later; cancellation must be immediate.
    quietly(() => this.controller.abort())
    quietly(() => { if (!this.socket.destroyed) this.socket.destroy() })
  }

  get headersSent() { return this.sent }
  get signal() { return this.controller.signal }

  private writeSlice(slice: Uint8Array): Promise<void> {
    if (this.signal.aborted || this.socket.destroyed) return Promise.reject(new Error("客户端连接已关闭"))
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => finish(new Error("客户端连接已关闭"))
      const finish = (error?: Error | null) => {
        this.signal.removeEventListener("abort", onAbort)
        if (error) { this.destroy(); reject(error) } else resolve()
      }
      this.signal.addEventListener("abort", onAbort)
      if (this.signal.aborted || this.socket.destroyed) { onAbort(); return }
      try { this.socket.write(slice, finish) }
      catch (error) { finish(error instanceof Error ? error : new Error(String(error))) }
    })
  }

  private writeBytes(bytes: Uint8Array): Promise<void> {
    const action = this.writing.then(async () => {
      if (bytes.length <= 64 * 1024) {
        await this.writeSlice(bytes)
        return
      }
      for (let offset = 0; offset < bytes.length; offset += 64 * 1024) {
        await this.writeSlice(bytes.subarray(offset, offset + 64 * 1024))
      }
    })
    this.writing = action.catch(() => {})
    return action
  }

  private write(data: string): Promise<void> {
    return this.writeBytes(utf8Encoder.encode(data))
  }

  async json(status: number, value: unknown) {
    if (this.sent) return
    const bodyBytes = utf8Encoder.encode(JSON.stringify(value))
    const headBytes = utf8Encoder.encode(`HTTP/1.1 ${status} ${status === 200 ? "OK" : "Error"}\r\nContent-Type: application/json; charset=utf-8\r\n${CORS_HEADERS}Cache-Control: no-store\r\nContent-Length: ${bodyBytes.byteLength}\r\nConnection: close\r\n\r\n`)
    const combined = new Uint8Array(headBytes.byteLength + bodyBytes.byteLength)
    combined.set(headBytes, 0)
    combined.set(bodyBytes, headBytes.byteLength)
    this.sent = true
    await this.writeBytes(combined)
    this.ended = true
    this.closeSocket()
  }

  async noContent() {
    if (this.sent) return
    this.sent = true
    await this.write(`HTTP/1.1 204 No Content\r\n${CORS_HEADERS}Cache-Control: no-store\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`)
    this.ended = true
    this.closeSocket()
  }

  async startEvents() {
    if (this.sent) return
    this.sent = true
    this.eventsMode = true
    await this.write(`HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\n${CORS_HEADERS}Cache-Control: no-store\r\nX-Accel-Buffering: no\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n`)
    this.probeClient()
  }

  async event(value: unknown) {
    await this.chunk(`data: ${typeof value === "string" ? value : JSON.stringify(value)}\n\n`)
  }

  /** Coalesce SSE events decoded from the same upstream TCP chunk into a single socket write. */
  async events(values: readonly unknown[]) {
    if (!values.length) return
    if (values.length === 1) return this.event(values[0])
    let body = ""
    for (const value of values) {
      body += `data: ${typeof value === "string" ? value : JSON.stringify(value)}\n\n`
      if (body.length >= 16 * 1024) {
        await this.chunk(body)
        body = ""
      }
    }
    if (body) await this.chunk(body)
  }

  /** Responses API 的流式事件带事件名，客户端按 event 字段分派（如 response.output_text.delta）。 */
  async namedEvent(name: string, value: unknown) {
    await this.chunk(`event: ${name}\ndata: ${typeof value === "string" ? value : JSON.stringify(value)}\n\n`)
  }

  /** Coalesce multiple named Responses API SSE events into fewer TCP chunk writes. */
  async namedEvents(items: ReadonlyArray<{ name: string; data: unknown }>) {
    if (!items.length) return
    if (items.length === 1) return this.namedEvent(items[0].name, items[0].data)
    let body = ""
    for (const item of items) {
      body += `event: ${item.name}\ndata: ${typeof item.data === "string" ? item.data : JSON.stringify(item.data)}\n\n`
      if (body.length >= 16 * 1024) {
        await this.chunk(body)
        body = ""
      }
    }
    if (body) await this.chunk(body)
  }

  async comment() { await this.chunk(": keep-alive\n\n") }

  private async chunk(body: string) {
    if (!this.sent || this.ended) throw new Error("事件流已结束")
    const payload = utf8Encoder.encode(body)
    const head = utf8Encoder.encode(`${payload.byteLength.toString(16)}\r\n`)
    const frame = new Uint8Array(head.byteLength + payload.byteLength + 2)
    frame.set(head, 0)
    frame.set(payload, head.byteLength)
    frame.set(CRLF_BYTES, head.byteLength + payload.byteLength)
    await this.writeBytes(frame)
  }

  async endEvents(doneMarker = true) {
    if (this.ended || this.socket.destroyed) return
    try {
      if (!this.sent) return this.destroy()
      // Responses API 以 response.completed 事件结束，不发送 chat completions 的 [DONE] 标记。
      if (doneMarker) await this.event("[DONE]")
      this.ended = true
      await this.write("0\r\n\r\n")
      this.closeSocket()
    } catch {
      this.ended = true
      this.destroy()
    }
  }

  async fail(error: unknown) {
    if (this.ended) return
    try {
      if (this.headersSent) {
        await this.event({ error: { message: error instanceof Error ? error.message : String(error), type: "api_error" } })
        await this.endEvents()
      } else await this.json(500, { error: { message: "服务内部错误", type: "api_error" } })
    } catch { this.destroy() }
  }
}

type BodyReader = (incoming: Buffer) => Buffer | null

function fixedBodyReader(length: number): BodyReader {
  if (length === 0) return () => Buffer.alloc(0)
  const body = Buffer.allocUnsafe(length)
  let written = 0
  return incoming => {
    const count = Math.min(length - written, incoming.length)
    if (count > 0) {
      body.set(incoming.subarray(0, count), written)
      written += count
    }
    return written === length ? body : null
  }
}

// Fixed 16 KB pages keep tiny HTTP chunks from retaining a separate Buffer view each.
function chunkedBodyReader(): BodyReader {
  const pages: Buffer[] = []
  let size = 0, remaining = 0
  let state: "size" | "data" | "dataEnd" | "finalEnd" = "size"
  let hasDigit = false, extension = false, sawCR = false

  return incoming => {
    let offset = 0
    while (offset < incoming.length) {
      if (state === "data") {
        const pageOffset = size % CHUNK_PAGE
        if (pageOffset === 0) pages.push(Buffer.allocUnsafe(CHUNK_PAGE))
        const count = Math.min(remaining, incoming.length - offset, CHUNK_PAGE - pageOffset)
        pages[pages.length - 1].set(incoming.subarray(offset, offset + count), pageOffset)
        offset += count
        size += count
        remaining -= count
        if (remaining === 0) state = "dataEnd"
        continue
      }

      const byte = incoming[offset++]
      if (state === "dataEnd" || state === "finalEnd") {
        if (byte !== (sawCR ? 10 : 13))
          throw new Error(state === "finalEnd" ? "不支持请求尾部字段" : "分块请求格式错误")
        sawCR = !sawCR
        if (sawCR) continue
        if (state === "finalEnd") {
          const body = Buffer.allocUnsafe(size)
          for (let position = 0; position < size; position += CHUNK_PAGE)
            body.set(pages[position / CHUNK_PAGE].subarray(0, size - position), position)
          return body
        }
        state = "size"
      } else if (sawCR && byte === 10) {
        state = remaining === 0 ? "finalEnd" : "data"
        hasDigit = extension = sawCR = false
      } else if (extension) {
        sawCR = byte === 13
      } else {
        if (sawCR) throw new Error("分块请求格式错误")
        if (hasDigit && byte === 13) sawCR = true
        else if (hasDigit && byte === 59) extension = true
        else {
          const lower = byte | 32
          const digit = byte >= 48 && byte <= 57 ? byte - 48 : lower >= 97 && lower <= 102 ? lower - 87 : -1
          if (digit < 0) throw new Error("分块请求格式错误")
          hasDigit = true
          remaining = remaining * 16 + digit
          if (!Number.isSafeInteger(remaining) || size + remaining > MAX_BODY) throw new Error("请求体超过 8 MB")
        }
      }
    }
    return null
  }
}

export class RawHttpServer {
  private readonly peers = new Set<Socket>()
  private readonly server: Server
  private allowLan = false

  constructor(private readonly handler: (input: HttpInput, reply: HttpReply) => Promise<void>) {
    this.server = createServer({ noDelay: true, allowHalfOpen: true, keepAlive: true, keepAliveInitialDelay: 15_000 }, socket => this.accept(socket))
    this.server.on("error", error => { try { console.error("HTTP 服务错误", error) } catch { } })
  }

  get running() { return this.server.listening }
  get port() {
    const address = this.server.address()
    return address && typeof address !== "string" ? address.port : null
  }

  setLan(lan: boolean) {
    this.allowLan = lan
  }

  private listenOnce(options: { port: number; host?: string }): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const fail = (error: Error) => { this.server.removeListener("error", fail); reject(error) }
      this.server.once("error", fail)
      try {
        this.server.listen(options, () => {
          this.server.removeListener("error", fail)
          resolve()
        })
      } catch (error) {
        this.server.removeListener("error", fail)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  async start(port: number, lan: boolean) {
    this.allowLan = lan
    // Omit host first to bind dual-stack wildcard on iOS NWListener (avoids fixed-port 127.0.0.1
    // bind failures and accepts both IPv4 127.0.0.1 and IPv6 ::1 localhost). Local-only access is
    // strictly enforced at accept() when allowLan is false.
    const candidates: Array<{ port: number; host?: string }> = [
      { port },
      { port, host: "0.0.0.0" },
      ...(lan ? [] : [{ port, host: "127.0.0.1" }]),
    ]
    let lastError: unknown
    for (const candidate of candidates) {
      try {
        await this.listenOnce(candidate)
        return
      } catch (error) {
        lastError = error
        const code = (error as { code?: string } | null)?.code ?? ""
        const msg = error instanceof Error ? error.message : String(error)
        if (code === "EADDRINUSE" || code === "EACCES" || /EADDRINUSE|address already in use/i.test(msg)) throw error
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError ?? "监听启动失败"))
  }

  async stop() {
    const closed = this.server.listening ? new Promise<void>(resolve => this.server.close(() => resolve())) : Promise.resolve()
    for (const peer of this.peers) quietly(() => peer.destroy())
    this.peers.clear()
    await Promise.race([closed, new Promise<void>(resolve => setTimeout(resolve, 3_000))])
  }

  private accept(socket: Socket) {
    if (!this.allowLan && !isLocalPeer(socket)) {
      quietly(() => socket.destroy())
      return
    }
    if (this.peers.size >= MAX_CONCURRENT_PEERS) {
      quietly(() => socket.end("HTTP/1.1 503 Service Unavailable\r\nContent-Type: application/json; charset=utf-8\r\nConnection: close\r\nContent-Length: 64\r\n\r\n{\"error\":{\"message\":\"并发连接数过多\",\"type\":\"api_error\"}}"))
      return
    }
    this.peers.add(socket)
    socket.on("close", () => this.peers.delete(socket))
    socket.on("error", () => {})
    const reply = new HttpReply(socket)
    socket.on("timeout", () => reply.destroy())
    const idle = (ms: number) => quietly(() => socket.setTimeout(ms))
    idle(REQUEST_IDLE_TIMEOUT)
    let pendingHead: Buffer | null = null
    let headLength = 0
    let readBody: BodyReader | null = null
    let wireBodyBytes = 0
    let method = "", path = "", received = false
    socket.on("end", () => { if (!received) reply.destroy() })
    socket.on("data", data => {
      if (received) return
      const incoming = typeof data === "string" ? Buffer.from(data) : data
      try {
        let payload = incoming
        if (!readBody) {
          let head = incoming.subarray(0, MAX_HEADERS + HEADER_END.length)
          let headersEnd = pendingHead ? -1 : head.indexOf(HEADER_END)
          if (headersEnd < 0) {
            pendingHead ??= Buffer.allocUnsafe(MAX_HEADERS + HEADER_END.length)
            const count = Math.min(incoming.length, pendingHead.length - headLength)
            pendingHead.set(incoming.subarray(0, count), headLength)
            head = pendingHead.subarray(0, headLength + count)
            headersEnd = head.indexOf(HEADER_END, Math.max(0, headLength - HEADER_END.length + 1))
            if (headersEnd < 0) {
              headLength += count
              if (headLength > MAX_HEADERS && ![1, 2, 3].some(length => {
                const start = headLength - length
                return start <= MAX_HEADERS && head.toString("latin1", start) === HEADER_END.slice(0, length)
              })) throw new Error("请求头过大")
              return
            }
          }
          if (headersEnd > MAX_HEADERS) throw new Error("请求头过大")
          payload = incoming.subarray(headersEnd + HEADER_END.length - headLength)
          pendingHead = null
          const [first, ...lines] = head.toString("latin1", 0, headersEnd).split("\r\n")
          const match = /^(GET|POST|OPTIONS|HEAD) ([^\s]+) HTTP\/1\.[01]$/.exec(first)
          if (!match) throw new Error("仅支持 HTTP/1.0 或 HTTP/1.1 GET/POST/OPTIONS")
          method = match[1] === "HEAD" ? "GET" : match[1]
          path = normalizeRequestPath(match[2])
          if (!path) throw new Error("请求路径无效")
          const headers = new Map<string, string>()
          for (const line of lines) {
            if (!line) continue
            const colon = line.indexOf(":")
            if (colon <= 0) throw new Error("请求头格式错误")
            const name = line.slice(0, colon).trim().toLowerCase()
            const value = line.slice(colon + 1).trim()
            const existing = headers.get(name)
            if (existing !== undefined) {
              if (name === "content-length" && existing !== value) throw new Error("Content-Length 冲突")
              if (name !== "content-length") headers.set(name, `${existing}, ${value}`)
            } else headers.set(name, value)
          }
          if (method === "OPTIONS") {
            received = true
            void reply.noContent().catch(() => reply.destroy())
            return
          }
          const chunked = headers.get("transfer-encoding")?.toLowerCase() === "chunked"
          if (headers.has("transfer-encoding") && !chunked || chunked && headers.has("content-length")) throw new Error("请求体编码不受支持")
          const length = headers.get("content-length") ?? "0"
          if (!chunked && !/^\d+$/.test(length)) throw new Error("Content-Length 无效")
          const bodyLength = chunked ? 0 : Number(length)
          if (!Number.isSafeInteger(bodyLength) || bodyLength > MAX_BODY) throw new Error("请求体超过 8 MB")
          readBody = chunked ? chunkedBodyReader() : fixedBodyReader(bodyLength)
          if (headers.get("expect")?.toLowerCase() === "100-continue") socket.write("HTTP/1.1 100 Continue\r\n\r\n")
        }
        wireBodyBytes += payload.length
        if (wireBodyBytes > MAX_WIRE_BODY) throw new Error("请求体超过 8 MB")
        const complete = readBody(payload)
        if (!complete) return
        received = true
        idle(RESPONSE_IDLE_TIMEOUT)
        readBody = null
        void this.handler({ method, path, body: complete.toString("utf8") }, reply).catch(error => { void reply.fail(error) })
      } catch (error) {
        received = true
        readBody = pendingHead = null
        void reply.json(400, { error: { message: error instanceof Error ? error.message : String(error), type: "invalid_request_error" } }).catch(() => reply.destroy())
      }
    })
  }
}
