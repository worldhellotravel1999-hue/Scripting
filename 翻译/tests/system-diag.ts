// 验证系统翻译面板的诊断日志（2026-12-14）：写入不阻塞首帧、延后落盘、
// 会话结束时同步冲刷，且读回来的顺序与耗时字段完整。
import { Script } from "scripting"

const store = new Map<string, unknown>()
;(globalThis as any).Storage = {
  get: (key: string) => store.get(key) ?? null,
  set: (key: string, value: unknown) => { store.set(key, value) },
  remove: (key: string) => { store.delete(key) },
}

import { flushDiag, readDiag, recordDiag } from "../core/diag"

function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message)
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

const KEY = "lingo_translation_diag_v1"

async function main() {
  // 1) 写入同步返回，不落盘（首帧不被 Storage 拖住）。
  recordDiag("provider.start", { length: 12 })
  assert(store.get(KEY) === undefined, "诊断写入同步落盘了（会拖慢首帧）")

  // 2) 下一轮宏任务落盘。
  await sleep(30)
  const first = store.get(KEY) as unknown[] | undefined
  assert(Array.isArray(first) && first.length === 1, `诊断没有延后落盘：${JSON.stringify(first)}`)

  // 3) 连环写入合并成一次落盘，顺序保持。
  recordDiag("provider.prewarm", { ok: true, ms: 812 })
  recordDiag("card.firstEngine", { engine: "system", wallMs: 0 })
  flushDiag()
  const entries = readDiag()
  assert(entries.length === 3, `诊断条数异常：${entries.length}`)
  assert(entries.map((item) => item.event).join(",") === "provider.start,provider.prewarm,card.firstEngine", "诊断顺序异常")
  assert(entries.every((item) => Number.isFinite(item.t) && item.t >= 0), "诊断缺少相对耗时")
  assert(entries[1].data?.ms === 812, "诊断 data 未保留")
  console.log(`[diag-1] ok ${entries.map((item) => `${item.event}@${item.t}ms`).join(" ")}`)

  // 4) 环形缓冲上限：只保留最近 24 条。
  for (let index = 0; index < 30; index += 1) recordDiag(`flood.${index}`)
  flushDiag()
  const capped = readDiag()
  assert(capped.length === 24, `诊断缓冲未按上限截断：${capped.length}`)
  assert(capped[capped.length - 1].event === "flood.29", "诊断截断丢了最新条目")
  console.log(`[diag-2] ok capped=${capped.length} latest=${capped[capped.length - 1].event}`)

  Script.exit("system-diag ok")
}

void main().catch((reason) => {
  const message = reason instanceof Error ? reason.message : String(reason)
  console.log(`[diag] FAIL ${message}`)
  Script.exit(`system-diag failed: ${message}`)
})
