import type { RequestRecord } from "../local/store"
import { chinaDayStart, dayMillis, dedupeRequests, reportModelId } from "../local/usageArchive"

export type AccountSlice = { category: string; value: number; color: number }
export type AccountUsage = ReadonlyMap<string, AccountSlice[]>

// Only request details carry a UID. Deduplicate across all accounts before assigning a retry.
export function recentAccountUsage(entries: RequestRecord[], now: number): AccountUsage {
  const start = chinaDayStart(now) - 6 * dayMillis
  const byAccount = new Map<string, Map<string, AccountSlice>>()
  const colors = new Map<string, number>()
  for (const record of dedupeRequests(entries)) {
    const uid = record.accountUid
    if (!uid || !(record.at >= start && record.at <= now)) continue
    const category = reportModelId(record.model)
    if (!category || category === "raccoon:") continue
    let counts = byAccount.get(uid)
    if (!counts) { counts = new Map(); byAccount.set(uid, counts) }
    const previous = counts.get(category)
    if (previous) previous.value++
    else {
      const color = colors.get(category) ?? colors.size
      colors.set(category, color)
      counts.set(category, { category, value: 1, color })
    }
  }
  const charts = new Map<string, AccountSlice[]>()
  for (const [uid, counts] of byAccount) {
    charts.set(uid, Array.from(counts.values()).sort((a, b) => b.value - a.value || a.color - b.color))
  }
  return charts
}
