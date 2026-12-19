// 面板模块动态导入成本探针：provider 里「先发预热再 import 面板」是否值得，
// 取决于面板模块求值（fonts 目录扫描、tts、卡片）实际花多久。
import { Script } from "scripting"

async function main() {
  const started = Date.now()
  const module = await import("../views/translation-panel")
  const ms = Date.now() - started
  console.log(`[panel-import] ${ms}ms exports=${Object.keys(module).join(",")}`)
  const second = Date.now()
  await import("../views/translation-panel")
  console.log(`[panel-import] cached ${Date.now() - second}ms`)
  Script.exit("probe-panel-import done")
}

void main().catch((reason) => {
  console.log(`[panel-import] FAIL ${reason instanceof Error ? reason.message : String(reason)}`)
  Script.exit("probe-panel-import failed")
})
