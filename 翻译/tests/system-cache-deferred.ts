// 验证跨进程缓存写入不再卡在 await 链上（2026-12-14）：
// 1) queue 写后排到下一轮宏任务，调用方同步返回时还没有落盘；
// 2) 同一轮宏任务结束后落盘，跨进程可见；
// 3) 同一进程在落盘前读缓存，仍能命中（读取会先 flush）。
import { Script } from "scripting"

const store = new Map<string, unknown>()
;(globalThis as any).Storage = {
  get: (key: string) => store.get(key) ?? null,
  set: (key: string, value: unknown) => { store.set(key, value) },
  remove: (key: string) => { store.delete(key) },
}

import {
  flushSystemTranslationCache,
  queueSystemTranslationCache,
  readSystemTranslationCache,
  writeSystemTranslationCache,
} from "../core/system-cache"

function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message)
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

const KEY = "lingo_system_translation_cache_v1"

async function main() {
  const nonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  const text = `Deferred cache probe ${nonce}.`
  const value = `延迟缓存探针 ${nonce}`

  // 1) 排队后立即返回：此时不应该已经写盘。
  queueSystemTranslationCache(text, "en", "zh-Hans", value)
  assert(store.get(KEY) === undefined, "排队写入同步落盘了（仍阻塞 await 链）")

  // 2) 下一轮宏任务落盘。
  await sleep(30)
  const persisted = store.get(KEY) as Record<string, unknown> | undefined
  assert(persisted && Object.keys(persisted).length === 1, `排队写入没有落盘：${JSON.stringify(persisted)}`)
  assert(readSystemTranslationCache(text, "en", "zh-Hans") === value, "落盘后读取不到译文")
  console.log("[cache-1] ok 排队写入延后落盘")

  // 3) 落盘前读取：flush 自己就能命中（同一进程连续翻译）。
  const text2 = `Deferred cache probe two ${nonce}.`
  const value2 = `第二个探针 ${nonce}`
  queueSystemTranslationCache(text2, "en", "zh-Hans", value2)
  assert(readSystemTranslationCache(text2, "en", "zh-Hans") === value2, "落盘前读取未命中排队条目")
  console.log("[cache-2] ok 落盘前读取命中")

  // 4) 会话收尾同步冲刷，不依赖后面的定时器。
  const text3 = `Deferred cache probe three ${nonce}.`
  queueSystemTranslationCache(text3, "en", "zh-Hans", `第三个 ${nonce}`)
  flushSystemTranslationCache()
  assert(readSystemTranslationCache(text3, "en", "zh-Hans")?.startsWith("第三个"), "flush 没有同步落盘")
  console.log("[cache-3] ok flush 同步落盘")

  // 5) 语义保留：译文与原文相同不落盘。
  const before = JSON.stringify(store.get(KEY) ?? {})
  writeSystemTranslationCache(text, "en", "zh-Hans", text)
  assert(JSON.stringify(store.get(KEY) ?? {}) === before, "相同译文被写进了缓存")
  console.log("[cache-4] ok 相同译文不落盘")

  Script.exit("system-cache-deferred ok")
}

void main().catch((reason) => {
  const message = reason instanceof Error ? reason.message : String(reason)
  console.log(`[cache] FAIL ${message}`)
  Script.exit(`system-cache-deferred failed: ${message}`)
})
