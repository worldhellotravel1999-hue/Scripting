export type UsageRange = "all" | "today" | "24h" | "3d" | "7d" | "30d"

export type UiPreferences = {
  usageRange: UsageRange
  serviceSettingsExpanded: boolean
  demoDismissed: boolean
}
const KEY = "wb2api.local.ui-preferences"
const ranges = new Set<UsageRange>(["all", "today", "24h", "3d", "7d", "30d"])
const defaults: UiPreferences = {
  usageRange: "all",
  serviceSettingsExpanded: false,
  demoDismissed: false,
}

export function uiPreferences(): UiPreferences {
  try {
    const value = Storage.get<unknown>(KEY)
    if (!value || typeof value !== "object" || Array.isArray(value)) return { ...defaults }
    const saved = value as Partial<UiPreferences>
    return {
      usageRange: ranges.has(saved.usageRange as UsageRange) ? saved.usageRange as UsageRange : defaults.usageRange,
      serviceSettingsExpanded: saved.serviceSettingsExpanded === true,
      demoDismissed: saved.demoDismissed === true,
    }
  } catch (error) {
    console.warn("读取界面偏好失败", error)
    return { ...defaults }
  }
}

export function saveUiPreferences(patch: Partial<UiPreferences>): void {
  try {
    const next = { ...uiPreferences(), ...patch }
    if (!Storage.set(KEY, next)) console.warn("保存界面偏好失败")
  } catch (error) {
    console.warn("保存界面偏好失败", error)
  }
}
