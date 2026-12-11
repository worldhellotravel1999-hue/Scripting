import { GeometryReader, HStack, Text, VStack, useEffect, useRef, useState, type VirtualNode } from "scripting"
import { accountCredentialVersion, accounts, todayInChina, type Account } from "../local/store"
import { checkin, fetchCheckinCalendar, type CheckinCalendarData } from "../local/upstream"
import { CalendarActionTile, CalendarStatus, calendarFeedbackDuration, calendarTileHeight, calendarTileRadius, type CalendarAction, type CalendarNotice } from "./ActionControls"
import { refreshBalanceAfterMutation } from "./balanceRefresh"
import { layout, palette } from "./DashboardTheme"
import { Busy } from "./Shared"

const eligible = (account: Account) => account.site === "cn" && !account.enterpriseId
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

type CheckinResult = { error?: string; balanceError?: string }
type CalendarResult = { uid: string; data?: CheckinCalendarData; error?: string }
type CalendarState = { key: string; results: CalendarResult[] }
// Keep the last calendar across account-page visits so reopening the list does not
// reload every account's activity again. Fresh data is still fetched after a
// check-in, an account change or when the cached snapshot is old.
type CalendarCacheEntry = { key: string; loader: typeof fetchCheckinCalendar; results: CalendarResult[]; at: number }
const calendarCacheTTL = 5 * 60_000
let calendarCache: CalendarCacheEntry | null = null
let calendarCacheEpoch = 0

type CalendarCell = { date: string; active: boolean; unknown: boolean; future: boolean; signed: "all" | "some" | null }

// The upstream heatmap is activity, not a history of confirmed check-ins.
export function calendarCells(day: string, items: Account[], results: CalendarResult[]): CalendarCell[] {
  const [year, month] = day.split("-").map(Number)
  const length = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const maps = new Map(results.map(result => [result.uid, Array.isArray(result.data?.heatmap)
    ? new Map(result.data.heatmap.filter(cell => cell && typeof cell.date === "string").map(cell => [cell.date, cell.score])) : null]))
  const checked = items.filter(item => item.checkedIn === day).length
  return Array.from({ length }, (_, index) => {
    const date = `${day.slice(0, 8)}${String(index + 1).padStart(2, "0")}`
    const future = date > day
    const scores = items.map(item => maps.get(item.uid)?.get(date))
    const active = !future && scores.some(score => score != null && score > 0)
    const unknown = !future && (!items.length || scores.some(score => score == null))
    const signed = date === day && checked ? checked === items.length ? "all" : "some" : null
    return { date, active, unknown, future, signed }
  })
}

function CalendarGrid({ cells, actions }: { cells: CalendarCell[]; actions: CalendarAction[] }) {
  const lead = (new Date(`${cells[0].date}T00:00:00Z`).getUTCDay() + 6) % 7
  const firstAction = lead + cells.length
  const weeks = Math.ceil((firstAction + actions.length) / 7)
  const gap = 4
  const rowGap = 3
  const headerHeight = 15
  const height = headerHeight + weeks * (calendarTileHeight + rowGap)
  return <VStack frame={{ height }}>
    <GeometryReader>{({ size }) => {
      const width = Math.max(1, (size.width - gap * 6) / 7)
      return <VStack alignment="leading" spacing={rowGap}>
        <HStack spacing={gap}>{["一", "二", "三", "四", "五", "六", "日"].map(label =>
          <Text key={label} font="caption2" foregroundStyle={palette.muted} frame={{ width, height: headerHeight }}>{label}</Text>)}</HStack>
        {Array.from({ length: weeks }, (_, row) => <HStack key={row} spacing={gap}>
          {Array.from({ length: 7 }, (_, column) => {
            const slot = row * 7 + column
            const shortcut = actions[slot - firstAction]
            if (shortcut) return <CalendarActionTile key={slot} width={width} {...shortcut} />
            const cell = cells[slot - lead]
            if (!cell) return <VStack key={slot} frame={{ width, height: calendarTileHeight }} accessibilityHidden />
            const label = cell.future ? "未来日期" : cell.signed === "all" ? "今日全部已签到" : cell.signed === "some" ? "今日部分已签到" : cell.active ? "有活动记录" : cell.unknown ? "记录未知" : "无活动记录"
            const partial = cell.unknown && (cell.active || !!cell.signed) ? "，部分活动记录未知" : ""
            const fill = cell.signed === "all" ? palette.heat4 : cell.signed === "some" ? palette.heat2 : cell.active ? palette.greenWash : cell.unknown ? palette.well : palette.surface
            const ink = cell.signed === "all" ? palette.heatOnStrong : cell.active || cell.signed ? palette.green : cell.future ? palette.faint : palette.muted
            return <VStack key={cell.date} spacing={0} frame={{ width, height: calendarTileHeight }} accessibilityElement="ignore"
              accessibilityLabel={`${cell.date}，${label}${partial}`} background={{ style: fill, shape: { type: "rect", cornerRadius: calendarTileRadius } }}
              animation={{ animation: Animation.easeOut(0.35), value: `${cell.active}:${cell.unknown}:${cell.signed}` }}>
              <Text font="caption2" fontWeight={cell.signed ? "semibold" : "medium"} monospacedDigit foregroundStyle={ink}
                opacity={cell.future ? 0.6 : 1}>{String(Number(cell.date.slice(-2)))}</Text>
            </VStack>
          })}
        </HStack>)}
      </VStack>
    }}</GeometryReader>
  </VStack>
}

export function useCheckinOperation() {
  const [running, setRunning] = useState(false)
  const [lastRun, setLastRun] = useState<{ day: string; results: Record<string, CheckinResult> } | null>(null)
  const [completedRuns, setCompletedRuns] = useState(0)
  const [feedback, setFeedback] = useState<{ day: string; at: number } | null>(null)
  const lock = useRef(false)

  useEffect(() => {
    if (!feedback) return
    const timer = setTimeout(() => {
      try { setFeedback(current => current === feedback ? null : current) }
      catch (error) { console.warn("清除签到反馈失败", error) }
    }, calendarFeedbackDuration)
    return () => clearTimeout(timer)
  }, [feedback])

  async function checkInAll() {
    if (lock.current) return
    const startedDay = todayInChina()
    const supported = accounts().filter(eligible)
    if (!supported.length) return
    const pending = supported.filter(account => account.checkedIn !== startedDay)
    if (!pending.length) {
      setFeedback({ day: startedDay, at: Date.now() })
      return
    }
    lock.current = true
    setRunning(true)
    setFeedback(null)
    setLastRun({ day: startedDay, results: {} })
    // Reads that started before the check-in must not repopulate the cache afterwards.
    calendarCacheEpoch += 1
    calendarCache = null
    try {
      for (const { uid } of pending) {
        const current = accounts().find(account => account.uid === uid)
        if (startedDay !== todayInChina()) break
        if (!current || !eligible(current) || current.checkedIn === startedDay) continue
        const result: CheckinResult = {}
        try {
          await checkin(uid)
          try { await refreshBalanceAfterMutation(uid) }
          catch (error) { result.balanceError = message(error) }
        } catch (error) { result.error = message(error) }
        setLastRun(previous => ({ day: startedDay, results: { ...previous?.results, [uid]: result } }))
      }
    } finally {
      lock.current = false
      setRunning(false)
      setCompletedRuns(value => value + 1)
      setFeedback({ day: todayInChina(), at: Date.now() })
      // Check-in changes the heatmap; the next view must read it again.
      calendarCacheEpoch += 1
      calendarCache = null
    }
  }
  return { running, lastRun, completedRuns, feedback, checkInAll }
}

export function CheckinCard({ items, operation, shortcuts = [], details, notice, loadCalendar = fetchCheckinCalendar }: {
  items: Account[]; operation: ReturnType<typeof useCheckinOperation>; shortcuts?: CalendarAction[]; details?: VirtualNode; notice?: CalendarNotice
  loadCalendar?: typeof fetchCheckinCalendar
}) {
  const { running, lastRun, completedRuns, feedback, checkInAll } = operation
  const day = todayInChina()
  const [, setClock] = useState(day)
  const supported = items.filter(eligible)
  const completed = supported.filter(account => account.checkedIn === day).length
  const done = supported.length > 0 && completed === supported.length
  const results = lastRun?.day === day ? lastRun.results : undefined
  const failures = supported.filter(account => account.checkedIn !== day && !!results?.[account.uid]?.error)
  const balanceFailures = supported.filter(account => !!results?.[account.uid]?.balanceError)
  const calendarCacheKey = JSON.stringify([day, supported.map(account => [account.uid, accountCredentialVersion(account.uid)])])
  const calendarKey = JSON.stringify([calendarCacheKey, completedRuns])
  const cachedCalendar = calendarCache?.key === calendarCacheKey && calendarCache.loader === loadCalendar ? calendarCache : null
  const [calendar, setCalendar] = useState<CalendarState | null>(() => cachedCalendar
    ? { key: calendarKey, results: cachedCalendar.results }
    : null)

  useEffect(() => {
    const timer = setInterval(() => {
      try { setClock(todayInChina()) } catch (error) { console.warn("更新签到日期失败", error) }
    }, 30_000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    let active = true
    if (!supported.length) return () => { active = false }
    const epoch = calendarCacheEpoch
    const cached = calendarCache
    if (cached?.key === calendarCacheKey && cached.loader === loadCalendar && Date.now() - cached.at < calendarCacheTTL) {
      setCalendar(current => current?.key === calendarKey && current.results === cached.results
        ? current
        : { key: calendarKey, results: cached.results })
      return () => { active = false }
    }
    void Promise.all(supported.map(async account => {
      try {
        const data = await loadCalendar(account.uid)
        if (!Array.isArray(data?.heatmap)) throw new Error("上游未返回签到日历数据")
        return { uid: account.uid, data }
      } catch (error) { return { uid: account.uid, error: message(error) } }
    })).then(results => {
      if (!active || epoch !== calendarCacheEpoch) return
      // A failed account must be retried the next time the page opens.
      if (!results.some(result => result.error))
        calendarCache = { key: calendarCacheKey, loader: loadCalendar, results, at: Date.now() }
      setCalendar({ key: calendarKey, results })
    }).catch(error => {
      if (active && epoch === calendarCacheEpoch)
        setCalendar({ key: calendarKey, results: supported.map(account => ({ uid: account.uid, error: message(error) })) })
    })
    return () => { active = false }
  }, [calendarKey, loadCalendar])

  const calendarResults = calendar?.key === calendarKey ? calendar.results : null
  const calendarFailed = calendarResults?.some(result => result.error) ?? false
  const cells = calendarCells(day, supported, calendarResults ?? [])
  const calendarIncomplete = !!calendarResults && (calendarResults.some(result => result.data?.incomplete) || cells.some(cell => cell.unknown))
  const hasAccounts = supported.length > 0
  const title = done && !running ? "今日已签到" : failures.length && !running ? "重试签到" : "每日签到"
  const failed = failures.length > 0 && !running && !done
  let status = "无可签到账号"
  if (hasAccounts) {
    let outcome = completed ? "部分已签到" : "待签到"
    if (running) outcome = lastRun?.day === day ? "签到中…" : "上一轮签到处理中…"
    else if (done) outcome = "全部已签到"
    else if (failed) outcome = completed ? "部分签到失败" : "签到失败"
    status = `${outcome} · ${completed}/${supported.length}`
  }
  const tone = done || running ? "green" : failed ? "orange" : "neutral"
  const action: CalendarAction = {
    title, status, imageAsset: "calendar-checkin.png",
    icon: done && !running ? "checkmark.circle" : failed ? "exclamationmark.circle" : "calendar",
    tone,
    hint: !hasAccounts ? "添加国内个人账号后即可签到" : running ? undefined : done ? "查看今日签到结果" : "为今天尚未签到的国内个人账号签到",
    disabled: !hasAccounts, busy: running, action: checkInAll,
  }
  const checkinNotice: CalendarNotice | undefined = !running && feedback?.day === day
    ? { title: "今日签到", icon: action.icon, status, tone, at: feedback.at } : undefined
  const latestNotice = checkinNotice && (!notice || checkinNotice.at >= notice.at) ? checkinNotice : notice
  return <VStack alignment="leading" spacing={8} padding={{ horizontal: 10, vertical: 8 }}
    frame={{ maxWidth: "infinity", alignment: "leading" }} background={{ style: palette.pinkWash, shape: { type: "rect", cornerRadius: layout.radius } }}>
      <Text font="caption" fontWeight="semibold" foregroundStyle={palette.muted} accessibilityAddTraits="isHeader"
        frame={{ maxWidth: "infinity", alignment: "leading" }}>{`${Number(day.slice(5, 7))} 月活动日历`}</Text>
      <CalendarGrid cells={cells} actions={[action, ...shortcuts]} />
      {running && <Text font="caption" foregroundStyle={palette.green}>{status}</Text>}
      {(running || feedback?.day === day) && <>
        {failures.map(account => <Text key={account.uid} font="caption" foregroundStyle={palette.red}>{`${account.nickname || account.uid} 签到失败：${results?.[account.uid]?.error}`}</Text>)}
        {balanceFailures.map(account => <Text key={account.uid} font="caption" foregroundStyle={palette.orange}>{`${account.nickname || account.uid} 已签到，余额更新失败：${results?.[account.uid]?.balanceError}`}</Text>)}
      </>}
      {details}
      <CalendarStatus notice={latestNotice} />
      {hasAccounts && !calendarResults && <Busy text="正在读取活动日历…" />}
      {hasAccounts && <>
        {(calendarFailed || calendarIncomplete) && <Text font="caption" foregroundStyle={palette.orange} frame={{ maxWidth: "infinity", alignment: "leading" }}>{calendarFailed ? "部分日历读取失败，记录可能不完整。" : "部分活动记录未知，日历可能不完整。"}</Text>}
        {calendarResults?.filter(result => result.error).map(result => <Text key={result.uid} font="caption" foregroundStyle={palette.orange}>
          {`${supported.find(account => account.uid === result.uid)?.nickname || result.uid} 日历读取失败：${result.error}`}
        </Text>)}
      </>}
  </VStack>
}
