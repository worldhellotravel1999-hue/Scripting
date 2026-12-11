import { Button, HStack, Image, Menu, Text, VStack, useEffect, useMemo, useState } from "scripting"
import type { Account, ModelEntry, RequestRecord } from "../local/store"
import type { UsageArchive } from "../local/usageArchive"
import { saveUiPreferences, uiPreferences, type UsageRange } from "../local/uiPreferences"
import { ActionButton } from "./ActionControls"
import { ReportHeader, Surface, layout, palette } from "./DashboardTheme"
import { demoReport } from "./demoData"
import { CompactRelation, Heatmap } from "./UsageCharts"
import { chinaDayStart, dailyUsage, dayMillis, reportRequests, summarizeModels } from "./modelUsageVisuals"

const rangeOptions = [
  { value: "all", label: "全部记录" }, { value: "today", label: "今天" }, { value: "24h", label: "近 24 小时" },
  { value: "3d", label: "近 3 天" }, { value: "7d", label: "近 7 天" }, { value: "30d", label: "近 30 天" },
] as const
type Range = UsageRange
const rangeDays = { "24h": 1, "3d": 3, "7d": 7, "30d": 30 }
const emptyArchive: UsageArchive = { throughAt: 0, days: {} }

export function UsageBands({ entries, catalog, now, items, archive }: {
  entries: RequestRecord[]; catalog: ModelEntry[]; now: number; items: Account[]; archive?: UsageArchive
}) {
  const [range, setRange] = useState<Range>(() => uiPreferences().usageRange)
  const [showDemo, setShowDemo] = useState(false)
  const archiveDays = archive ? Object.keys(archive.days).length : 0
  const demoMode = showDemo && !entries.length && !archiveDays
  useEffect(() => { if (entries.length || archiveDays) setShowDemo(false) }, [entries.length, archiveDays])
  const demo = useMemo(() => demoMode ? demoReport(now) : null, [demoMode, now])
  const displayEntries = demo?.entries ?? entries
  const displayCatalog = demo?.catalog ?? catalog
  const displayItems = demo?.items ?? items
  const displayArchive = demo ? emptyArchive : archive
  // Day-based ranges align to Beijing midnight; only the rolling 24-hour view uses `now`.
  const from = range === "all" ? -Infinity
    : range === "today" ? chinaDayStart(now)
    : range === "24h" ? now - dayMillis
    : chinaDayStart(now) - (rangeDays[range] - 1) * dayMillis
  const filteredEntries = useMemo(() => reportRequests(displayEntries).filter(item => item.at >= from && item.at <= now), [displayEntries, from, now])
  const rows = useMemo(() => summarizeModels(filteredEntries, displayCatalog, displayItems, displayArchive, from, now),
    [filteredEntries, displayCatalog, displayItems, displayArchive, from, now])
  const activity = useMemo(() => dailyUsage(filteredEntries, displayCatalog, from, now, displayItems, displayArchive),
    [filteredEntries, displayCatalog, from, now, displayItems, displayArchive])
  const currentRange = rangeOptions.find(option => option.value === range)!
  const hasHistory = displayEntries.length > 0 || archiveDays > 0
  function selectRange(value: Range) {
    setRange(value)
    saveUiPreferences({ usageRange: value })
  }
  function changeDemo(enabled: boolean) { setShowDemo(enabled); selectRange("all") }

  return <VStack alignment="leading" spacing={10} frame={{ maxWidth: "infinity", alignment: "leading" }}
    onAppear={() => setRange(uiPreferences().usageRange)}>
    <Surface radius={layout.reportRadius}>
      <VStack alignment="leading" spacing={12} padding={{ horizontal: layout.gutter, vertical: 14 }} frame={{ maxWidth: "infinity", alignment: "leading" }}>
        <ReportHeader title="用量概览" icon="chart.bar.xaxis" trailing={hasHistory ?
          <Menu accessibilityLabel="统计时段" accessibilityValue={currentRange.label} menuOrder="fixed" buttonStyle="plain" menuIndicator="hidden"
            label={<HStack spacing={5} padding={{ horizontal: 8 }} frame={{ minWidth: layout.hitTarget, minHeight: layout.hitTarget }} contentShape="rect"
              foregroundStyle={palette.blue}>
              <Text font="caption2" fontWeight="medium" lineLimit={1}>{currentRange.label}</Text>
              <Image systemName="chevron.down" font="caption2" frame={{ width: 10 }} accessibilityHidden />
            </HStack>}>
            {rangeOptions.map(option => <Button key={option.value} title={option.label} systemImage={range === option.value ? "checkmark" : undefined}
              action={() => selectRange(option.value)} />)}
          </Menu> : undefined} />
        {demoMode && <HStack spacing={8}>
          <Text font="caption2" foregroundStyle={palette.muted} frame={{ maxWidth: "infinity", alignment: "leading" }}>本地演示数据</Text>
          <ActionButton title="退出演示" icon="xmark" kind="quiet" iconOnly action={() => changeDemo(false)} />
        </HStack>}
        {rows.length ? <Heatmap rows={rows} activity={activity} /> : <CompactRelation rows={rows} progress={1}
          empty={<VStack alignment="leading" spacing={2} frame={{ maxWidth: "infinity", alignment: "leading" }}>
            <Text font="footnote" fontWeight="medium" foregroundStyle={palette.ink}>{hasHistory ? "这段时间没有请求" : "还没有请求记录"}</Text>
            <ActionButton title={hasHistory ? "查看全部记录" : "查看演示"} icon={hasHistory ? "clock" : "play"} kind="quiet"
              action={hasHistory ? () => selectRange("all") : () => changeDemo(true)} />
          </VStack>} />}
      </VStack>
    </Surface>
  </VStack>
}
