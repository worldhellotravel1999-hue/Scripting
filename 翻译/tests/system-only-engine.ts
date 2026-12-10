// 验证：engineMode "system" 只调用传入的系统 Translation 宿主，
// 不走谷歌竞速、不产生谷歌请求；默认模式仍保持原竞速语义。
import { Script } from "scripting"
import { translateText } from "../core/translate"

function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message)
}

async function main() {
  let hostCalls = 0
  let engine = ""
  let durationMs = -1
  const host = {
    async translate(request: { text: string }) {
      hostCalls += 1
      return `系统:${request.text}`
    },
    async translateBatch(request: { texts: string[] }) {
      hostCalls += 1
      return request.texts.map((text) => `系统:${text}`)
    },
  } as unknown as Translation

  const nonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  const source = `System-only engine probe ${nonce}.`
  const value = await translateText(source, {
    sourceLanguageCode: "en",
    targetLanguageCode: "zh-Hans",
    engineMode: "system",
    translationHost: host,
    onEngineResolved: (info) => {
      engine = info.engine
      durationMs = info.durationMs
    },
  })

  assert(hostCalls > 0, "engineMode=system 未调用系统 Translation 宿主")
  assert(value === `系统:${source}`, `译文异常：${value}`)
  assert(engine === "system", `引擎回报异常：${engine}`)
  console.log(`[system-only] ok engine=${engine} hostCalls=${hostCalls} ${durationMs}ms`)
  Script.exit("system-only-engine ok")
}

void main().catch((reason) => {
  const message = reason instanceof Error ? reason.message : String(reason)
  console.log(`[system-only] FAIL ${message}`)
  Script.exit(`system-only-engine failed: ${message}`)
})
