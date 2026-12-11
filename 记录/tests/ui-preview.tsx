import { NavigationStack, useState } from "scripting"
import { demoAccounts } from "../local/demo"
import { todayInChina } from "../local/store"
import { AccountList } from "../ui/Accounts"
import { CheckinCard } from "../ui/Checkin"
import { AccountsLink, AccountsPage, DashboardView } from "../ui/Dashboard"
import { UsageBands } from "../ui/Data"
import { ServiceControl } from "../ui/ReportControls"
import { HomeActions } from "../ui/Sync"
import { ModelMetricsMatrix } from "../ui/UsageCharts"
import { dailyUsage, summarizeModels } from "../ui/modelUsageVisuals"
import { demoReport } from "../ui/demoData"

const noop = () => {}
const idle = async () => {}
const checkinOperation = { running: false, lastRun: null, completedRuns: 0, feedback: null, checkInAll: idle }
const previewCalendar = async () => ({ heatmap: Array.from({ length: 28 }, (_, index) => ({
  date: new Date(Date.parse(`${todayInChina()}T00:00:00Z`) - (27 - index) * 86_400_000).toISOString().slice(0, 10),
  score: index % 4 === 0 ? null : index % 3,
})) })

type Page = "home" | "accounts" | "usage" | "heatmap" | "relation" | "matrix" | "management" | "empty"

type PreviewProps = { page?: Page; scheme?: "light" | "dark"; width?: number; rotationOn?: boolean; checkin?: "completed" | "unavailable"; serviceState?: "stopped" | "running" | "lan"; calendarFeedback?: boolean }
type FixtureProps = Required<Omit<PreviewProps, "scheme" | "width">>

function Fixture({ page, rotationOn, checkin, serviceState, calendarFeedback }: FixtureProps) {
  const [serviceRunning, setServiceRunning] = useState(serviceState !== "stopped")
  const [connection, setConnection] = useState({ host: "", portText: "8787", lan: serviceState === "lan" })
  const [rotation, setRotation] = useState(rotationOn)
  const [cloudSync, setCloudSync] = useState(false)
  const [fixedUid, setFixedUid] = useState("demo-cn-00000000-0000-4000-8000-000000000001")
  const items = demoAccounts().map((item, index) => ({
    ...item, uid: `demo-cn-00000000-0000-4000-8000-00000000000${index + 1}`,
    nickname: index === 0 ? "示例账号 · 国内个人版" : item.nickname,
  }))
  const now = Date.now()
  const report = demoReport(now)
  if (page === "matrix") {
    const [row] = summarizeModels(report.entries, report.catalog, report.items)
    const activity = dailyUsage(report.entries, report.catalog, -Infinity, now, report.items)
    return <ModelMetricsMatrix row={row} activity={activity} />
  }
  const shownItems = page === "empty" ? [] : items
  const usage = <UsageBands {...report} entries={page === "empty" ? [] : report.entries} now={now} />
  const accountExtras = <HomeActions items={shownItems} fixedUid={fixedUid} rotation={rotation} cloudSync={cloudSync}
    changeSync={() => setCloudSync(value => !value)} changeRotation={() => setRotation(value => !value)} selectFixed={setFixedUid}
    rotationFeedback={calendarFeedback ? { at: now, enabled: rotation } : undefined}
    renderCalendar={(shortcuts, details, notice) => <CheckinCard shortcuts={shortcuts} details={details} notice={notice}
      operation={checkinOperation}
      items={checkin === "unavailable" ? [] : shownItems.map(item => ({ ...item, checkedIn: todayInChina() }))} loadCalendar={previewCalendar} />} />
  const accountList = shownItems.length ? <AccountList items={shownItems} demo refreshingAll={false}
    authorize={noop} requestRemove={noop} move={noop} /> : undefined
  const { host, portText, lan } = connection
  const port = Number(portText)
  const defaultHost = lan ? "192.168.0.100" : "127.0.0.1"
  const accountsPage = <AccountsPage items={shownItems} defaultEnabled={serviceRunning} onChanged={noop}
    renderAccountList={accountList ? () => accountList : undefined} accountExtras={accountExtras} />
  if (page === "accounts" || page === "management") return accountsPage
  const service = <ServiceControl accountsLink={<AccountsLink destination={accountsPage} />} control={{
    service: { running: serviceRunning, port, lan, keptAlive: serviceRunning, activityActive: serviceRunning, backgroundIssue: "", activityIssue: "", lastError: "" },
    busy: false, toggle: async next => setServiceRunning(next), save: async next => { setConnection(next); return true },
    applyLan: async enabled => setConnection(current => ({ ...current, lan: enabled })),
    baseURL: `http://${host || defaultHost}:${port}/v1`, host, defaultHost, port, minimize: noop,
  }} />
  return <DashboardView service={service} usage={usage} />
}

export default function Preview({ page = "home", scheme = "light", width, rotationOn = true, checkin = "completed",
  serviceState = "stopped", calendarFeedback = false }: PreviewProps) {
  return <NavigationStack preferredColorScheme={scheme} environments={{ colorScheme: scheme }} frame={width ? { width } : undefined}>
    <Fixture page={page} rotationOn={rotationOn} checkin={checkin} serviceState={serviceState} calendarFeedback={calendarFeedback} />
  </NavigationStack>
}
