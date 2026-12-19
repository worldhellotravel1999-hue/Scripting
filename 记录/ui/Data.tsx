import { Button, HStack, Image, Menu, Text, VStack, useMemo, useState } from "scripting"
import type { Account, ModelEntry, RequestRecord } from "../local/store"
import type { UsageArchive } from "../local/usageArchive"
import { saveUiPreferences, uiPreferences, type UsageRange } from "../local/uiPreferences"
import { layout, palette } from "./DashboardTheme"
import { Heatmap } from "./UsageCharts"
import { chinaDayStart, dailyUsage, dayMillis, reportRequests, summarizeModels } from "./modelUsageVisuals"

const rangeOptions = [
  { value: "all", label: "全部记录" }, { value: "today", label: "今天" }, { value: "24h", label: "近 24 小时" },
  { value: "3d", label: "近 3 天" }, { value: "7d", label: "近 7 天" }, { value: "30d", label: "近 30 天" },
] as const
type Range = UsageRange
const rangeDays = { "24h": 1, "3d": 3, "7d": 7, "30d": 30 }

export function UsageBands({ entries, catalog, now, items, archive, demoMode }: {
  entries: RequestRecord[]; catalog: ModelEntry[]; now: number; items: Account[]; archive?: UsageArchive
  demoMode: boolean
}) {
  const [range, setRange] = useState<Range>(() => demoMode ? "all" : uiPreferences().usageRange)
  const archiveDays = archive ? Object.keys(archive.days).length : 0
  // Day-based ranges align to Beijing midnight; only the rolling 24-hour view uses `now`.
  const from = range === "all" ? -Infinity
    : range === "today" ? chinaDayStart(now)
    : range === "24h" ? now - dayMillis
    : chinaDayStart(now) - (rangeDays[range] - 1) * dayMillis
  const filteredEntries = useMemo(() => reportRequests(entries).filter(item => item.at >= from && item.at <= now), [entries, from, now])
  const rows = useMemo(() => summarizeModels(filteredEntries, catalog, items, archive, from, now),
    [filteredEntries, catalog, items, archive, from, now])
  const activity = useMemo(() => dailyUsage(filteredEntries, catalog, from, now, items, archive),
    [filteredEntries, catalog, from, now, items, archive])
  const currentRange = rangeOptions.find(option => option.value === range)!
  const hasHistory = entries.length > 0 || archiveDays > 0
  function selectRange(value: Range) {
    setRange(value)
    if (!demoMode) saveUiPreferences({ usageRange: value })
  }
  const rangeMenu = hasHistory ?
    <Menu accessibilityLabel="统计时段" accessibilityValue={currentRange.label} menuOrder="fixed" buttonStyle="plain" menuIndicator="hidden"
      label={<HStack spacing={5} padding={{ horizontal: 8 }} frame={{ minWidth: layout.hitTarget, minHeight: layout.hitTarget }} contentShape="rect"
        foregroundStyle={palette.blue}>
        <Text font="caption2" fontWeight="medium" lineLimit={1}>{currentRange.label}</Text>
        <Image systemName="chevron.down" font="caption2" frame={{ width: 10 }} accessibilityHidden />
      </HStack>}>
      {rangeOptions.map(option => <Button key={option.value} title={option.label} systemImage={range === option.value ? "checkmark" : undefined}
        action={() => selectRange(option.value)} />)}
    </Menu> : undefined

  return <VStack alignment="leading" spacing={12} padding={{ horizontal: layout.gutter, bottom: 14 }}
    frame={{ maxWidth: "infinity", alignment: "leading" }} onAppear={() => { if (!demoMode) setRange(uiPreferences().usageRange) }}>
    <Heatmap rows={rows} activity={activity} trailing={rangeMenu} />
  </VStack>
}
