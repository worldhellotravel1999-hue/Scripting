import { AppEvents, Script, type ScenePhase } from "scripting"

// 脚本最小化和 App 进入后台是两个独立状态。仅暂停界面轮询，不影响 HTTP 服务与流式心跳定时器。
export function foregroundInterval(refresh: () => void, ms: number): () => void {
  let background = false
  let timer: ReturnType<typeof setInterval> | undefined
  const pause = () => {
    if (timer !== undefined) clearInterval(timer)
    timer = undefined
  }
  const resume = () => {
    let minimized = false
    try { minimized = typeof Script.isMinimized === "function" && Script.isMinimized() } catch { }
    if (!background && !minimized) timer ??= setInterval(refresh, ms)
  }
  const phaseChanged = (phase: ScenePhase) => {
    if (phase === "background") { background = true; pause() }
    if (phase === "active") { background = false; resume() }
  }
  let hasSceneListener = false
  try {
    if (typeof AppEvents !== "undefined" && AppEvents?.scenePhase?.addListener) {
      AppEvents.scenePhase.addListener(phaseChanged)
      hasSceneListener = true
    }
  } catch { }
  let offMinimize: (() => void) | undefined
  let offResume: (() => void) | undefined
  try { if (typeof Script.onMinimize === "function") offMinimize = Script.onMinimize(pause) } catch { }
  try { if (typeof Script.onResume === "function") offResume = Script.onResume(resume) } catch { }
  resume()
  return () => {
    pause()
    offMinimize?.()
    offResume?.()
    if (hasSceneListener) {
      try { AppEvents.scenePhase.removeListener(phaseChanged) } catch { }
    }
  }
}
