import { AbortController, Script } from "scripting"
import { readChatStream } from "../local/chat"
import { ChatTransportError, ChatUpstreamError, ClientClosedError, canSwitchAfterRejection } from "../local/chatErrors"
import { chatUsageChunk } from "../local/usage"
import { ResponsesStream } from "../local/responses"

// scripting-ts run tests/stream-recovery.ts --timeout 30
const model = "test-model"
const utf8 = new TextEncoder()
const frame = (event: unknown) => utf8.encode(`data: ${JSON.stringify(event)}\n\n`)
const delta = (value: object, finish: string | null = null, index = 0) =>
  frame({ choices: [{ index, delta: value, finish_reason: finish }] })
const thought = delta({ reasoning_content: "思" })
const stop = delta({}, "stop")
const done = utf8.encode("data: [DONE]\n\n")
const reset = Object.assign(new Error("connection reset by peer"), { code: "ECONNRESET" })
const cancel = Symbol("cancel pending read")
type Step = Uint8Array | Error | typeof cancel
type Source = Awaited<ReturnType<Parameters<typeof readChatStream>[0]>>

function equal(label: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}

function fixture(...attempts: Step[][]) {
  const controller = new AbortController()
  const stream = new ResponsesStream(model)
  const events = stream.start()
  const opens: string[] = []
  const delivered: unknown[] = []
  // Like requestChat(uid, ...), this opener is bound to one account for the logical request.
  const uid = "fixture-account"
  const open = async (): Promise<Source> => {
    const steps = attempts[opens.length]
    opens.push(uid)
    if (!steps) throw new Error(`unexpected open #${opens.length}`)
    let cursor = 0
    const reader = {
      async read() {
        const step = steps[cursor++]
        if (step === undefined) return { done: true }
        if (step instanceof Error) throw step
        if (step === cancel) {
          // Abort while read() is outstanding, before any output can prohibit a retry.
          void Promise.resolve().then(() => controller.abort())
          return new Promise<never>(() => {})
        }
        return { done: false, value: { toUint8Array: () => step } }
      },
      releaseLock() {},
    }
    // Only the native Data reader boundary is simulated.
    return { dataStream: { getReader: () => reader } } as unknown as Source
  }
  const run = async (choiceCount = 1) => {
    const result = await readChatStream(open, model, async event => {
      delivered.push(event)
      events.push(...stream.delta(event))
    }, controller.signal, choiceCount)
    events.push(...stream.finish(result.usage))
    return result
  }
  const named = (name: string) => events.filter(event => event.name === `response.${name}`)
  return { run, opens, named, delivered, stream }
}

type Fixture = ReturnType<typeof fixture>
async function failure(f: Fixture, choiceCount = 1) {
  try { await f.run(choiceCount) } catch (error) { return error }
  throw new Error("expected stream failure, got success")
}
function transport(error: unknown, reason: ChatTransportError['reason']) {
  if (!(error instanceof ChatTransportError)) throw new Error(`expected ChatTransportError, got ${error}`)
  equal("transport phase and reason", [error.phase, error.reason], ["read", reason])
}
function answer(f: Fixture, expected: string) {
  const completed = f.named("completed")
  equal("created / completed count", [f.named("created").length, completed.length], [1, 1])
  equal("visible text", f.named("output_text.delta").map(e => e.data.delta).join(""), expected)
  const response = completed[0].data.response as { id: string; output: { content: { text: string }[] }[] }
  equal("final id", response.id, f.stream.responseId)
  equal("final items and text", response.output.map(item => item.content.map(part => part.text)), [[expected]])
}

const tests: [string, () => Promise<void>][] = [
  ["1201 个思考分块后 reset，只发送一次，不重跑生成", async () => {
    const f = fixture([...Array<Uint8Array>(1201).fill(thought), reset], [delta({ content: "不应执行" }), stop, done])
    transport(await failure(f), "网络连接中断")
    equal("opens / thoughts / completed", [f.opens.length, f.delivered.length, f.named("completed").length], [1, 1201, 0])
  }],
  ["没有收到任何 SSE 帧就 reset 或 EOF，也只发送一次", async () => {
    for (const [steps, reason] of [[[reset], "网络连接中断"], [[], "连接提前结束"]] as const) {
      const f = fixture([...steps], [stop, done])
      transport(await failure(f), reason)
      equal("opens / completed", [f.opens.length, f.named("completed").length], [1, 0])
    }
  }],
  ["只对初始 HTTP 拒绝允许换号，HTTP 5xx 与 SSE 错误不能重发", async () => {
    for (const [initialRejection, status, quota, expected] of [
      [true, 429, false, true], [true, 402, false, true], [true, 403, true, true], [true, 403, false, false],
      [true, 503, true, false], [true, 502, false, false], [false, 429, true, false], [false, 200, true, false],
    ] as const) equal(`switch (${initialRejection}, ${status}, ${quota})`, canSwitchAfterRejection(new ChatUpstreamError("fixture", "fixture", status, initialRejection), quota), expected)
  }],
]

const committedCases: [string, Uint8Array, string, number][] = [
  ["正文", delta({ content: "半句" }), "output_text.delta", 1],
  ["工具参数", delta({ tool_calls: [{ index: 0, id: "call_1", function: { name: "lookup", arguments: "{" } }] }), "function_call_arguments.delta", 1],
  ["仅含 ID 的工具调用", delta({ tool_calls: [{ index: 0, id: "call_1" }] }), "output_item.added", 0],
]
for (const [label, chunk, event, count] of committedCases) {
  tests.push([`${label}之后 reset 不重试`, async () => {
    const f = fixture([chunk, reset])
    transport(await failure(f), "网络连接中断")
    equal("opens", f.opens.length, 1)
    equal("published fragments", f.named(event).length, count)
    equal("completed", f.named("completed").length, 0)
  }])
}

tests.push(
  ["客户端取消正在进行的读取，不重试", async () => {
    const f = fixture([thought, cancel])
    const err = await failure(f)
    if (!(err instanceof ClientClosedError)) throw new Error(`expected ClientClosedError, got ${err}`)
    equal("opens", f.opens.length, 1)
  }],
  ["SSE 业务错误不重试", async () => {
    const f = fixture([thought, frame({ code: 1234, msg: "业务拒绝" })])
    const err = await failure(f)
    if (!(err instanceof ChatUpstreamError) || err instanceof ChatTransportError) throw new Error(`wrong error: ${err}`)
    equal("error / opens", [err.message, f.opens.length], ["业务拒绝", 1])
  }],
  ["finish_reason 后尾帧截断并 reset 仍成功", async () => {
    const f = fixture([delta({ content: "已完成" }), stop, utf8.encode('data: {"usage":'), reset])
    const result = await f.run()
    equal("opens", f.opens.length, 1)
    answer(f, "已完成")
    equal("missing Chat usage", chatUsageChunk(result, true), undefined)
    equal("unknown Responses usage", (f.named("completed")[0].data.response as { usage: unknown }).usage, null)
  }],
  ["两个 choice 仅一个结束时 reset 仍失败", async () => {
    const f = fixture([delta({ content: "答复" }, "stop", 0), reset])
    transport(await failure(f, 2), "网络连接中断")
    equal("opens / completed", [f.opens.length, f.named("completed").length], [1, 0])
  }],
  ["正文后正常 EOF 提早结束，失败且不重试", async () => {
    const f = fixture([delta({ content: "未完" })])
    transport(await failure(f), "连接提前结束")
    equal("opens / completed", [f.opens.length, f.named("completed").length], [1, 0])
  }],
  ["仅思考后正常 EOF，不重发", async () => {
    const f = fixture([thought], [thought])
    transport(await failure(f), "连接提前结束")
    equal("opens / completed", [f.opens.length, f.named("completed").length], [1, 0])
  }],
  ["合并分散的上游用量，避免重复回传且不把积分换算成 Token", async () => {
    const f = fixture([
      frame({ choices: [{ delta: { content: "完成" } }], usage: { prompt_tokens: 12, credit: 0.025, cache_read_input_tokens: 8 } }),
      stop, frame({ choices: [], usage: { completion_tokens: 3, completion_tokens_details: { reasoning_tokens: 2 } } }),
      frame({ choices: [], usage: {} }), done,
    ])
    const result = await f.run()
    equal("final upstream usage", result.usage, { prompt_tokens: 12, credit: 0.025, cache_read_input_tokens: 8, completion_tokens: 3, completion_tokens_details: { reasoning_tokens: 2 }, total_tokens: 15 })
    equal("no interim usage on deltas", f.delivered.map(event => (event as { usage?: unknown }).usage), [undefined, undefined])
    equal("Chat opt out", chatUsageChunk(result, false), undefined)
    equal("Chat summary", chatUsageChunk(result, true), { id: result.id, object: "chat.completion.chunk", created: result.created, model, choices: [], usage: result.usage })
    const response = f.named("completed")[0].data.response as { usage: unknown }
    equal("Responses summary", response.usage, { input_tokens: 12, output_tokens: 3, total_tokens: 15, input_tokens_details: { cached_tokens: 8 }, output_tokens_details: { reasoning_tokens: 2 } })
  }],
  ["中文按完整字符分块", async () => {
    const bytes = delta({ content: "中文分块" })
    const split = bytes.indexOf(0xe4) + 3 // 中 = E4 B8 AD
    equal("UTF-8 for 中", Array.from(bytes.slice(split - 3, split)), [0xe4, 0xb8, 0xad])
    const f = fixture([bytes.slice(0, split), bytes.slice(split), stop, done])
    await f.run()
    answer(f, "中文分块")
  }],
  ["中文 UTF-8 码点跨字节分块", async () => {
    const bytes = delta({ content: "中文分块" })
    const start = bytes.indexOf(0xe4)
    equal("UTF-8 for 中", Array.from(bytes.slice(start, start + 3)), [0xe4, 0xb8, 0xad])
    const f = fixture([bytes.slice(0, start + 1), bytes.slice(start + 1, start + 2), bytes.slice(start + 2), stop, done])
    await f.run()
    equal("opens", f.opens.length, 1)
    answer(f, "中文分块")
  }],
)

async function main() {
  const lines: string[] = []
  let passed = 0
  for (const [name, run] of tests) {
    try { await run(); passed++; lines.push(`PASS ${name}`) }
    catch (error) { lines.push(`FAIL ${name} — ${error}`) }
  }
  const report = [`${passed}/${tests.length} 通过`, ...lines].join("\n")
  Script.exit(report)
}

void main().catch(error => Script.exit(`FAIL 测试运行器 — ${error}`))
