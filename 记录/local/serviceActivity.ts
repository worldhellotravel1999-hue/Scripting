import { LiveActivity } from "scripting"
import { SERVICE_ACTIVITY_NAME, ServiceLiveActivity, type ServiceActivityState } from "../live_activity"
import { clearServiceActivityRef, saveServiceActivityRef, serviceActivityRef } from "./serviceControl"

const ACTIVITY_ID = "wb2api.local.service-activity-id"
const RENDERER_VERSION = "wb2api.local.service-activity-renderer"
const CURRENT_RENDERER_VERSION = 12
let activity: LiveActivity<ServiceActivityState> | null = null
let dismissed = false
let lastActivityReason = ""

export function resetServiceActivityDismissed(): void { dismissed = false }
export function serviceActivityReason(): string { return lastActivityReason }

// 活动已结束/被系统移除：不再计入现存列表，可安全清理引用。
const isGone = async (id: string, status: string | null) =>
  status === "dismissed" || (status === "ended" || status === null) && !(await LiveActivity.getAllActivitiesIds()).includes(id)

async function savedActivity(): Promise<LiveActivity<ServiceActivityState> | null> {
  if (activity) return activity
  const id = Storage.get<string>(ACTIVITY_ID) ?? serviceActivityRef()?.activityId
  if (!id) return null
  try { activity = await LiveActivity.from<ServiceActivityState>(id, SERVICE_ACTIVITY_NAME) }
  catch { activity = null }
  if (!activity && await isGone(id, await LiveActivity.getActivityState(id))) {
    Storage.remove(ACTIVITY_ID)
    clearServiceActivityRef(id)
  }
  return activity
}

export function serviceActivityDismissed(): boolean { return dismissed }

export async function showServiceActivity(state: ServiceActivityState): Promise<boolean> {
  lastActivityReason = ""
  if (Storage.get<number>(RENDERER_VERSION) !== CURRENT_RENDERER_VERSION &&
    (Storage.get<string>(ACTIVITY_ID) || serviceActivityRef())) {
    try { await endServiceActivity({ ...state, keptAlive: false }) } catch { /* Clear stale reference below. */ }
  }
  if (!await LiveActivity.areActivitiesEnabled()) {
    lastActivityReason = "请在系统设置中开启 Scripting 实时活动"
    return false
  }
  const existing = await savedActivity()
  if (existing) {
    const status = await existing.getActivityState()
    if (status === "dismissed") {
      dismissed = true
      activity = null
      Storage.remove(ACTIVITY_ID)
      if (existing.activityId) clearServiceActivityRef(existing.activityId)
    } else if (status === "ended") {
      await endServiceActivity({ ...state, keptAlive: false }).catch(() => {})
    } else {
      if (await existing.update(state)) {
        const id = existing.activityId ?? Storage.get<string>(ACTIVITY_ID)
        if (id) saveServiceActivityRef(id, state)
        return true
      }
      // Stale handle failed to update: tear down and recreate automatically.
      await endServiceActivity({ ...state, keptAlive: false }).catch(() => {})
    }
  } else {
    // Orphan ID left over from a killed/reinstalled script must not permanently block Live Activity startup.
    const orphanId = Storage.get<string>(ACTIVITY_ID) ?? serviceActivityRef()?.activityId
    if (orphanId) {
      Storage.remove(ACTIVITY_ID)
      clearServiceActivityRef(orphanId)
    }
  }
  if (dismissed || !state.keptAlive) return false
  const next = ServiceLiveActivity()
  if (!await next.start(state)) {
    lastActivityReason = "实时活动未开启，请在前台重试或检查系统权限"
    return false
  }
  activity = next
  const id = next.activityId
  if (!id || !Storage.set(ACTIVITY_ID, id)) {
    await next.end({ ...state, keptAlive: false }, { dismissTimeInterval: 0 })
    activity = null
    throw new Error("实时活动 ID 保存失败")
  }
  try { saveServiceActivityRef(id, state) }
  catch (error) {
    await next.end({ ...state, keptAlive: false }, { dismissTimeInterval: 0 })
    activity = null
    Storage.remove(ACTIVITY_ID)
    throw error
  }
  Storage.set(RENDERER_VERSION, CURRENT_RENDERER_VERSION)
  return true
}

export async function endServiceActivity(finalState: ServiceActivityState): Promise<boolean> {
  dismissed = false
  const id = Storage.get<string>(ACTIVITY_ID) ?? serviceActivityRef()?.activityId ?? activity?.activityId
  if (!id) return true
  const existing = await LiveActivity.from<ServiceActivityState>(id, SERVICE_ACTIVITY_NAME)
  if (existing) {
    if (!await isGone(id, await existing.getActivityState())) {
      if (!await existing.end(finalState, { dismissTimeInterval: 0 })) return false
    }
  } else {
    const status = await LiveActivity.getActivityState(id)
    if (status !== "dismissed" && (status === "active" || status === "stale" || (await LiveActivity.getAllActivitiesIds()).includes(id))) return false
  }
  activity = null
  Storage.remove(ACTIVITY_ID)
  clearServiceActivityRef(id)
  return true
}

export function forgetEndedServiceActivity(id: string): void {
  if (Storage.get<string>(ACTIVITY_ID) === id) Storage.remove(ACTIVITY_ID)
  if (activity?.activityId === id) activity = null
  clearServiceActivityRef(id)
}
