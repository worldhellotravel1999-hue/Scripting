import { LiveActivity, Navigation, Script } from "scripting"
import { currentServiceRunId, gatewayState, restoreGateway, stopGateway } from "./local/gateway"
import { forgetEndedServiceActivity } from "./local/serviceActivity"
import { clearPendingStop, pendingStopId, serviceActivityRef } from "./local/serviceControl"
import { compactUsageHistory, flushUsageRecords, migrateCredentialKeys } from "./local/store"
import { App } from "./ui/App"

async function run() {
  let exiting = false
  const exitAfterActivityEnds = async (runId: string, activityId: string) => {
    const currentRun = currentServiceRunId()
    if (exiting || pendingStopId() !== runId || currentRun && currentRun !== runId) return
    exiting = true
    try {
      forgetEndedServiceActivity(activityId)
      await stopGateway()
      clearPendingStop(runId)
    } catch (error) { console.error("HTTP 服务停止时清理失败", error) }
    finally {
      flushUsageRecords()
      LiveActivity.removeActivityUpdateListener(onActivityUpdate)
      Script.exit()
    }
  }
  const onActivityUpdate = (detail: { id: string; state: string }) => {
    const ref = serviceActivityRef()
    if (ref?.activityId === detail.id && pendingStopId() === ref.state.runId &&
      (detail.state === "ended" || detail.state === "dismissed"))
      void exitAfterActivityEnds(ref.state.runId, detail.id)
  }
  const checkPendingStop = async (): Promise<boolean> => {
    const pending = pendingStopId()
    const ref = serviceActivityRef()
    const currentRun = currentServiceRunId()
    if (!pending || ref?.state.runId !== pending || currentRun && currentRun !== pending) return false
    const state = await LiveActivity.getActivityState(ref.activityId)
    if (state === "ended" || state === "dismissed") await exitAfterActivityEnds(pending, ref.activityId)
    return true
  }
  let removeResume: (() => void) | undefined
  LiveActivity.addActivityUpdateListener(onActivityUpdate)
  try {
    try {
      const migration = migrateCredentialKeys()
      if (migration.failed) await Dialog.alert({ title: "钥匙串迁移未完成", message: `${migration.failed} 条凭据未能迁移或清理，请检查 iCloud 钥匙串状态。` })
    } catch (error) {
      await Dialog.alert({ title: "钥匙串暂不可用", message: error instanceof Error ? error.message : String(error) })
    }
    removeResume = Script.onResume(() => { void (async () => {
      try {
        if (await checkPendingStop()) return
        await restoreGateway()
        if (Script.supportsMinimization()) Script.enableMinimize(gatewayState().running)
      } catch (error) { console.warn("恢复 HTTP 服务失败", error) }
    })() })
    if (!await checkPendingStop()) await restoreGateway()
    compactUsageHistory()
    if (Script.supportsMinimization()) Script.enableMinimize(gatewayState().running)
    await Navigation.present(<App />)
  } finally {
    removeResume?.()
    LiveActivity.removeActivityUpdateListener(onActivityUpdate)
    try { await stopGateway() }
    finally { flushUsageRecords(); Script.exit() }
  }
}

void run()
