import { createServer, type Server, type Socket } from "node:net"
import { AbortController } from "scripting"

const MAX_BODY = 8 * 1024 * 1024
const MAX_HEADERS = 16 * 1024
const MAX_CONCURRENT_PEERS = 64
const REQUEST_IDLE_TIMEOUT = 60_000
const RESPONSE_IDLE_TIMEOUT = 610_000
const INTERFACE_CACHE_TTL_MS = 10_000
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
  private events = false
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
    if (!this.peerEnded || !this.events || this.ended || this.signal.aborted || this.probing) return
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

  private write(data: string): Promise<void> {
    const action = this.writing.then(async () => {
      const bytes = utf8Encoder.encode(data)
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

  async json(status: number, value: unknown) {
    if (this.sent) return
    const body = JSON.stringify(value)
    this.sent = true
    await this.write(`HTTP/1.1 ${status} ${status === 200 ? "OK" : "Error"}\r\nContent-Type: application/json; charset=utf-8\r\n${CORS_HEADERS}Cache-Control: no-store\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`)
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
    this.events = true
    await this.write(`HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\n${CORS_HEADERS}Cache-Control: no-store\r\nX-Accel-Buffering: no\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n`)
    this.probeClient()
  }

  async event(value: unknown) {
    await this.chunk(`data: ${typeof value === "string" ? value : JSON.stringify(value)}\n\n`)
  }

  /** Responses API 的流式事件带事件名，客户端按 event 字段分派（如 response.output_text.delta）。 */
  async namedEvent(name: string, value: unknown) {
    await this.chunk(`event: ${name}\ndata: ${typeof value === "string" ? value : JSON.stringify(value)}\n\n`)
  }

  async comment() { await this.chunk(": keep-alive\n\n") }

  private async chunk(body: string) {
    if (!this.sent || this.ended) throw new Error("事件流已结束")
    await this.write(`${Buffer.byteLength(body).toString(16)}\r\n${body}\r\n`)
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

// Incremental chunked decoder: each incoming slice is scanned once instead of
// re-parsing the whole buffered body for every TCP segment.
class ChunkedReceiver {
  private phase: "size" | "data" | "crlf" | "trailer" | "done" = "size"
  private line = ""
  private remaining = 0
  private expecting = 0
  private readonly parts: Buffer[] = []
  private size = 0

  feed(chunk: Buffer): Buffer | null {
    let offset = 0
    while (offset < chunk.length && this.phase !== "done") {
      if (this.phase === "size") {
        let completeLine = false
        while (offset < chunk.length) {
          const byte = chunk[offset++]
          if (this.line.endsWith("\r")) {
            if (byte !== 0x0a) throw new Error("分块请求格式错误")
            this.line = this.line.slice(0, -1)
            completeLine = true
            break
          }
          this.line += byte === 0x0d ? "\r" : String.fromCharCode(byte)
          if (this.line.length > 1024) throw new Error("分块请求格式错误")
        }
        if (!completeLine) return null
        const token = this.line.split(";", 1)[0]
        this.line = ""
        if (!/^[\da-f]+$/i.test(token)) throw new Error("分块请求格式错误")
        const length = Number.parseInt(token, 16)
        if (!Number.isSafeInteger(length) || this.size + length > MAX_BODY) throw new Error("请求体超过 8 MB")
        if (length === 0) { this.phase = "trailer"; this.expecting = 0; continue }
        this.remaining = length
        this.phase = "data"
        continue
      }
      if (this.phase === "data") {
        const take = Math.min(this.remaining, chunk.length - offset)
        if (take > 0) {
          this.parts.push(chunk.subarray(offset, offset + take))
          this.remaining -= take
          this.size += take
          offset += take
        }
        if (this.remaining === 0) { this.phase = "crlf"; this.expecting = 0 }
        continue
      }
      const trailer = this.phase === "trailer"
      while (this.expecting < 2 && offset < chunk.length) {
        if (chunk[offset] !== (this.expecting === 0 ? 0x0d : 0x0a)) throw new Error(trailer ? "不支持请求尾部字段" : "分块请求格式错误")
        this.expecting++
        offset++
      }
      if (this.expecting === 2) {
        this.expecting = 0
        this.phase = trailer ? "done" : "size"
      }
    }
    if (this.phase !== "done") return null
    const result = Buffer.allocUnsafe(this.size)
    let position = 0
    for (const part of this.parts) { result.set(part, position); position += part.length }
    return result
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
    let headerBytes: Buffer = Buffer.alloc(0)
    let headersEnd = -1
    let bodyLength = 0
    let chunked = false
    let chunkedRaw = 0
    let receiver: ChunkedReceiver | null = null
    const bodyParts: Buffer[] = []
    let bodyBytes = 0
    let method = "", path = "", received = false
    const deliver = (complete: Buffer) => {
      received = true
      idle(RESPONSE_IDLE_TIMEOUT)
      headerBytes = Buffer.alloc(0)
      bodyParts.length = 0
      void this.handler({ method, path, body: complete.toString("utf8") }, reply).catch(error => { void reply.fail(error) })
    }
    const feedBody = (data: Buffer) => {
      if (chunked) {
        chunkedRaw += data.length
        if (chunkedRaw > MAX_BODY + 64 * 1024) throw new Error("请求体超过 8 MB")
        const complete = receiver!.feed(data)
        if (complete) deliver(complete)
        return
      }
      if (data.length) {
        bodyParts.push(data)
        bodyBytes += data.length
      }
      if (bodyBytes < bodyLength) return
      let complete: Buffer
      if (bodyLength === 0) complete = Buffer.alloc(0)
      else if (bodyParts.length === 1 && bodyParts[0].length >= bodyLength) complete = bodyParts[0].subarray(0, bodyLength)
      else {
        complete = Buffer.allocUnsafe(bodyLength)
        let position = 0
        for (const part of bodyParts) {
          if (position >= bodyLength) break
          const slice = position + part.length > bodyLength ? part.subarray(0, bodyLength - position) : part
          complete.set(slice, position)
          position += slice.length
        }
      }
      deliver(complete)
    }
    socket.on("end", () => { if (!received) reply.destroy() })
    socket.on("data", data => {
      if (received) return
      const incoming = typeof data === "string" ? Buffer.from(data) : data
      try {
        if (headersEnd < 0) {
          if (headerBytes.length) {
            const combined = Buffer.allocUnsafe(headerBytes.length + incoming.length)
            combined.set(headerBytes, 0)
            combined.set(incoming, headerBytes.length)
            headerBytes = combined
          } else headerBytes = incoming
          headersEnd = headerBytes.indexOf("\r\n\r\n")
          if (headersEnd < 0) {
            if (headerBytes.length > MAX_HEADERS) throw new Error("请求头过大")
            return
          }
          if (headersEnd > MAX_HEADERS) throw new Error("请求头过大")
          const [first, ...lines] = headerBytes.toString("latin1", 0, headersEnd).split("\r\n")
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
            headerBytes = Buffer.alloc(0)
            void reply.noContent().catch(() => reply.destroy())
            return
          }
          chunked = headers.get("transfer-encoding")?.toLowerCase() === "chunked"
          if (headers.has("transfer-encoding") && !chunked || chunked && headers.has("content-length")) throw new Error("请求体编码不受支持")
          const length = headers.get("content-length") ?? "0"
          if (!chunked && !/^\d+$/.test(length)) throw new Error("Content-Length 无效")
          bodyLength = chunked ? 0 : Number(length)
          if (!Number.isSafeInteger(bodyLength) || bodyLength > MAX_BODY) throw new Error("请求体超过 8 MB")
          if (chunked) receiver = new ChunkedReceiver()
          if (headers.get("expect")?.toLowerCase() === "100-continue") socket.write("HTTP/1.1 100 Continue\r\n\r\n")
          const firstBody = headerBytes.subarray(headersEnd + 4)
          headerBytes = Buffer.alloc(0)
          feedBody(firstBody)
        } else feedBody(incoming)
      } catch (error) {
        received = true
        void reply.json(400, { error: { message: error instanceof Error ? error.message : String(error), type: "invalid_request_error" } }).catch(() => reply.destroy())
      }
    })
  }
}
