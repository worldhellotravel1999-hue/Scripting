// 验证：系统扩展优先走 translateInstalledBatch；长文本走 2 通道并发分片，
// 且不会误用宿主 translateBatch。
import { Script } from "scripting"
import { translateText } from "../core/translate"

function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message)
}

const P1 = "The settings screen now remembers the last selected language pair, so you can open it and start translating immediately. We also improved the layout on smaller phones and fixed a rare crash when switching targets quickly."
const P2 = "Search results are now grouped by project and sorted by the last edit time. Long lists scroll smoothly, and the search field keeps focus while results update quietly in the background."
const P3 = "Notifications can be muted for individual channels without leaving the conversation. Muted channels stay unread until you open them, and the badge count updates as soon as you return."
const P4 = "A new compact toolbar puts the most common actions within reach. Pin, archive, duplicate, and share without opening a menu, and customize which buttons appear in the toolbar."
const P5 = "Offline mode keeps recently viewed documents available without a connection. Edits made offline are queued and merged automatically when the device reconnects to the network."
const LONG = [P1, P2, P3, P4, P5].join("\n\n")

async function main() {
  let installedCalls = 0
  let hostCalls = 0
  let active = 0
  let maxActive = 0

  const host = {
    async translateInstalledBatch(request: { texts: string[] }) {
      installedCalls += 1
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise<void>((resolve) => setTimeout(resolve, 40))
      active -= 1
      return request.texts.map((text) => `I:${text}`)
    },
    async translateBatch() {
      hostCalls += 1
      throw new Error("host translateBatch should not be used")
    },
  } as unknown as Translation

  const nonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  let engine = ""
  const short = await translateText(`Short installed path probe ${nonce}.`, {
    sourceLanguageCode: "en",
    targetLanguageCode: "zh-Hans",
    engineMode: "system",
    translationHost: host,
    onEngineResolved: (info) => { engine = info.engine },
  })
  assert(short.startsWith("I:"), `短文本未走 installed：${short}`)
  assert(installedCalls === 1, `短文本 installed 调用次数异常：${installedCalls}`)
  assert(hostCalls === 0, `短文本误走宿主 translateBatch：${hostCalls}`)
  assert(engine === "system", `引擎回报异常：${engine}`)

  installedCalls = 0
  maxActive = 0
  const progress: string[] = []
  const long = await translateText(`Probe ${nonce}.\n\n${LONG}`, {
    sourceLanguageCode: "en",
    targetLanguageCode: "zh-Hans",
    engineMode: "system",
    translationHost: host,
    onProgress: (value) => { progress.push(value) },
  })
  assert(long.startsWith("I:"), `长文本未走 installed：${long.slice(0, 20)}`)
  assert(installedCalls >= 2, `长文本分片数异常：${installedCalls}`)
  assert(maxActive >= 2, `长文本没有并发分片：maxActive=${maxActive}`)
  assert(hostCalls === 0, `长文本误走宿主 translateBatch：${hostCalls}`)
  assert(progress.length > 0, "长文本没有回报进度")

  console.log(`[installed] ok short=1 longCalls=${installedCalls} maxActive=${maxActive} progress=${progress.length}`)
  Script.exit("system-installed-engine ok")
}

void main().catch((reason) => {
  const message = reason instanceof Error ? reason.message : String(reason)
  console.log(`[installed] FAIL ${message}`)
  Script.exit(`system-installed-engine failed: ${message}`)
})
