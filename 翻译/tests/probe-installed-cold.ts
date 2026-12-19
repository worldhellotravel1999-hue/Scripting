// 真机冷/热耗时探针（2026-12-14）：在没有宿主 UI 的 scripting-ts 宿主里，
// 测量 translateInstalledBatch 的冷调用成本与重复调用成本，用来判断系统翻译
// 面板「第一次很慢」是否还残留引擎侧固定开销（预热覆盖不到的部分）。
//
// 预期：冷调用几百 ms ~ 数秒；重复同一对语言应明显更快。若冷调用本身就在
// 10s 以上，说明这台机器的语言包/模型需要预热更多（见 prewarmSystemTranslation）。
import { Script } from "scripting"

function ms(value: number) {
  return `${Math.round(value)}ms`
}

async function timed<T>(label: string, task: () => Promise<T>): Promise<T | null> {
  const started = Date.now()
  try {
    const value = await task()
    console.log(`[probe] ${label} ok ${ms(Date.now() - started)}`)
    return value
  } catch (reason) {
    console.log(`[probe] ${label} FAIL ${ms(Date.now() - started)} ${reason instanceof Error ? reason.message : String(reason)}`)
    return null
  }
}

async function main() {
  const translator = Translation.shared
  const installed = (translator as any).translateInstalledBatch
  if (typeof installed !== "function") {
    console.log("[probe] 当前系统不支持 translateInstalledBatch（需要 iOS 26+）")
    Script.exit("probe-installed-cold skipped")
    return
  }

  const sources = ["en", "zh-Hans"]
  const targets = ["zh-Hans", "en"]
  let index = 0
  for (const source of sources) {
    const target = targets[index]
    index += 1
    const texts = ["Hello, this is a cold start probe for the installed language batch."]
    const cold = await timed(`cold ${source}->${target}`, () => installed.call(translator, { texts, source, target }))
    if (!cold) continue
    await timed(`warm ${source}->${target}`, () => installed.call(translator, { texts, source, target }))
    await timed(`warm2 ${source}->${target}`, () => installed.call(translator, { texts, source, target }))
  }

  // 长一点的批量：卡片分片后每片都是这个量级，单片成本决定首屏进度。
  const long = "The settings screen now remembers the last selected language pair, so you can open it and start translating immediately."
  await timed("cold batch en->zh-Hans", () => installed.call(translator, { texts: [long], source: "en", target: "zh-Hans" }))

  Script.exit("probe-installed-cold done")
}

void main().catch((reason) => {
  console.log(`[probe] FAIL ${reason instanceof Error ? reason.message : String(reason)}`)
  Script.exit("probe-installed-cold failed")
})
