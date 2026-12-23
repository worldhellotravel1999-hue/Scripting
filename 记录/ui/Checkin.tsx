import {
  Circle, GeometryReader, HStack, Image, ProgressView, Rectangle, RoundedRectangle, Text, VStack, ZStack,
  useEffect, useRef, useState, type DynamicShapeStyle,
} from "scripting"
import { accountCredentialVersion, accounts, todayInChina, type Account } from "../local/store"
import { checkin, fetchCheckinCalendar, type CheckinCalendarData } from "../local/upstream"
import { rowMessage } from "./AccountGraph"
import { PressButton } from "./ActionControls"
import { calendarMarkHeight, CalendarSourceMark, CheckinMark, type CheckinSource } from "./CheckinIcons"
import { refreshBalanceAfterMutation } from "./balanceRefresh"
import { layout, matrixTones, nativeGlass, Outline, palette } from "./DashboardTheme"
import { raccoonCalendarCells } from "./RaccoonCheckin"
import { calendarDates, calendarGridHeight, calendarMonth, calendarRowGap, calendarTileHeight, calendarTileRadius, calendarWeekdayHeight } from "./calendarLayout"
import { foregroundInterval } from "./foregroundInterval"

const eligible = (account: Account) => account.site === "cn" && !account.enterpriseId
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

type CheckinResult = { error?: string; balanceError?: string }
type CalendarResult = { uid: string; data?: CheckinCalendarData; error?: string }
type CalendarState = { key: string; results: CalendarResult[] }
// Keep the last calendar across account-page visits so reopening the list does not
// reload every account's activity again. Fresh data is still fetched after a
// check-in, an account change or when the cached snapshot is old.
type CalendarCacheEntry = { key: string; loader: typeof fetchCheckinCalendar; results: CalendarResult[]; at: number; hasError?: boolean }
const calendarCacheTTL = 5 * 60_000
const calendarErrorCacheTTL = 60_000

function formatCheckinError(raw: string): string {
  const cleaned = rowMessage(raw)
  if (!cleaned) return ""
  if (/12153|refresh\s*token.*invalid|invalid.*refresh\s*token/i.test(cleaned)) {
    return "凭据已失效，请重新授权"
  }
  return cleaned
}
let calendarCache: CalendarCacheEntry | null = null
let calendarCacheEpoch = 0

type CalendarCell = { date: string; active: boolean; unknown: boolean; future: boolean; signed: "all" | "some" | null }

// The upstream heatmap is activity, not a history of confirmed check-ins.
export function calendarCells(day: string, items: Account[], results: CalendarResult[]): CalendarCell[] {
  const maps = new Map(results.map(result => [result.uid, Array.isArray(result.data?.heatmap)
    ? new Map(result.data.heatmap.filter(cell => cell && typeof cell.date === "string").map(cell => [cell.date, cell.score])) : null]))
  const checked = items.filter(item => item.checkedIn === day).length
  return calendarDates(day).map(date => {
    const future = date > day
    const scores = items.map(item => maps.get(item.uid)?.get(date))
    const active = !future && scores.some(score => score != null && score > 0)
    const unknown = !future && (!items.length || scores.some(score => score == null))
    const signed = date === day && checked ? checked === items.length ? "all" : "some" : null
    return { date, active, unknown, future, signed }
  })
}

const sourceNames = { work: "WorkBuddy", code: "CodeBuddy" } satisfies Record<CheckinSource, string>
type CodeCell = ReturnType<typeof raccoonCalendarCells>[number]

function dateLabel(work: CalendarCell, code: CodeCell, workCount: number, codeCount: number) {
  if (work.future) return `${work.date}，未来日期`
  const parts = [work.date]
  if (workCount) {
    const status = work.signed === "all" ? "今日全部已签到" : work.signed === "some" ? "今日部分已签到"
      : work.active ? "有活动记录" : work.unknown ? "活动记录未知" : "无活动记录"
    parts.push(`WorkBuddy ${status}`)
    if (work.unknown && (work.active || work.signed)) parts.push("部分活动记录未知")
  }
  if (codeCount) parts.push(`CodeBuddy ${code.signed ? `${code.signed}/${codeCount} 已确认签到` : "无本地确认记录"}`)
  if (!workCount && !codeCount) parts.push("暂无记录")
  return parts.join("，")
}

const tileShape = { type: "rect", cornerRadius: calendarTileRadius } as const
const calendarColors = {
  day: { light: "rgba(255,254,251,0.72)", dark: "rgba(255,255,255,0.06)" },
  signed: { light: "#F6DBB0", dark: "#57412A" },
  complete: { light: "#ECC085", dark: "#77532D" },
  ring: palette.orangeBright,
} satisfies Record<string, DynamicShapeStyle>

function CalendarGrid({ day, cells, codeCells, workCount, codeCount }: {
  day: string; cells: CalendarCell[]; codeCells: CodeCell[]; workCount: number; codeCount: number
}) {
  const { lead, weeks } = calendarMonth(day)
  const gap = 3
  // The scroll view needs a concrete height on the container outside GeometryReader.
  return <VStack spacing={0} frame={{ height: calendarGridHeight(weeks) }}>
    <GeometryReader>{({ size }) => {
      const width = Math.max(1, (size.width - gap * 6) / 7)
      return <VStack alignment="leading" spacing={calendarRowGap}>
        <HStack spacing={gap}>{["一", "二", "三", "四", "五", "六", "日"].map((label, index) =>
          <Text key={label} font={9} fontWeight="medium" foregroundStyle={index > 4 ? palette.blue : palette.muted}
            frame={{ width, height: calendarWeekdayHeight }}>{label}</Text>)}</HStack>
        {Array.from({ length: weeks }, (_, row) => <HStack key={row} spacing={gap}>
          {Array.from({ length: 7 }, (_, column) => {
            const slot = row * 7 + column
            const work = cells[slot - lead]
            if (!work) return <VStack key={slot} frame={{ width, height: calendarTileHeight }} accessibilityHidden />
            const code = codeCells[slot - lead]
            const signed = !!work.signed || code.signed > 0
            const all = signed && (!workCount || work.signed === "all") && (!codeCount || code.all)
            const today = work.date === day
            const fill = all ? calendarColors.complete : signed ? calendarColors.signed : calendarColors.day
            const ink = today || signed ? palette.orange : work.future ? palette.faint : palette.ink
            return <VStack key={work.date} spacing={2} frame={{ width, height: calendarTileHeight }} accessibilityElement="ignore"
              accessibilityLabel={`${today ? "今天，" : ""}${dateLabel(work, code, workCount, codeCount)}`}
              background={work.future ? undefined : { style: fill, shape: tileShape }}
              overlay={today ? <RoundedRectangle cornerRadius={calendarTileRadius} allowsHitTesting={false}
                stroke={{ shapeStyle: calendarColors.ring, strokeStyle: { lineWidth: 1.25 } }} /> : undefined}
              animation={{ animation: Animation.easeOut(0.24), value: `${today}:${work.active}:${work.signed}:${code.signed}` }}>
              <Text font={10} fontWeight={today ? "bold" : signed ? "semibold" : "medium"} monospacedDigit foregroundStyle={ink}
                frame={{ height: 13 }} opacity={work.future ? 0.78 : 1}>{String(Number(work.date.slice(-2)))}</Text>
              <HStack spacing={4} frame={{ height: calendarMarkHeight }}>
                {(work.active || work.signed) && <CalendarSourceMark source="work" activityOnly={!work.signed} />}
                {code.signed > 0 && <CalendarSourceMark source="code" />}
              </HStack>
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
  const lock = useRef(false)

  async function checkInAll() {
    if (lock.current) return
    const startedDay = todayInChina()
    const supported = accounts().filter(eligible)
    if (!supported.length) return
    const pending = supported.filter(account => account.checkedIn !== startedDay)
    if (!pending.length) return
    lock.current = true
    setRunning(true)
    setLastRun({ day: startedDay, results: {} })
    let succeeded = 0
    try {
      for (const { uid } of pending) {
        const current = accounts().find(account => account.uid === uid)
        if (startedDay !== todayInChina()) break
        if (!current || !eligible(current) || current.checkedIn === startedDay) continue
        const result: CheckinResult = {}
        try {
          await checkin(uid)
          succeeded += 1
          try { await refreshBalanceAfterMutation(uid) }
          catch (error) { result.balanceError = message(error) }
        } catch (error) { result.error = message(error) }
        setLastRun(previous => ({ day: startedDay, results: { ...previous?.results, [uid]: result } }))
      }
    } finally {
      lock.current = false
      setRunning(false)
      if (succeeded > 0) {
        setCompletedRuns(value => value + 1)
        // Only invalidate the heatmap when at least one check-in actually succeeded.
        calendarCacheEpoch += 1
        calendarCache = null
      }
    }
  }
  return { running, lastRun, completedRuns, checkInAll }
}

type CheckinOperation = Pick<ReturnType<typeof useCheckinOperation>, "running" | "lastRun" | "checkInAll">

function checkinProgress(completed: number, total: number, running: boolean, failed: boolean) {
  const done = total > 0 && completed === total
  const label = running ? "签到中" : done ? "签到完成" : failed ? "待重试" : "今日签到"
  const status = total ? `${label} ${completed}/${total}` : "暂无可签到账号"
  return { completed, total, running, done, failed, status }
}

function sourceStatus(day: string, source: CheckinSource, items: Account[], operation: CheckinOperation) {
  const pending = items.filter(item => item.checkedIn !== day)
  const results = operation.lastRun?.day === day ? operation.lastRun.results : undefined
  const awaitingStore = pending.filter(item => {
    const result = results?.[item.uid]
    return result && !result.error
  }).length
  const errors = items.flatMap(item => {
    const result = results?.[item.uid]
    const failure = item.checkedIn !== day ? result?.error : undefined
    const reason = failure ? formatCheckinError(failure) : result?.balanceError ? formatCheckinError(result.balanceError) : ""
    const note = failure ? `签到失败 · ${reason || "请重试"}`
      : result?.balanceError ? `余额更新失败 · ${reason || "请刷新"}` : undefined
    return note ? [{ text: note, failure: !!failure, reason }] : []
  })
  const failed = errors.some(error => error.failure)
  return {
    ...checkinProgress(items.length - pending.length, items.length, operation.running, failed),
    source, items, errors, checkInAll: operation.checkInAll, results, awaitingStore,
  }
}

type AccountCheckin = ReturnType<typeof sourceStatus>

// Both buttons and the grid use the same local day and eligible accounts.
function msUntilNextChinaMidnight(now = Date.now()): number {
  const chinaMs = now + 8 * 3_600_000
  const msInDay = ((chinaMs % 86_400_000) + 86_400_000) % 86_400_000
  return Math.max(1_000, 86_400_000 - msInDay + 1_000)
}

export function useCheckinDisplay(items: Account[], checkin: ReturnType<typeof useCheckinOperation>, codeCheckin: CheckinOperation) {
  const day = todayInChina()
  const [, setClock] = useState(day)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const schedule = () => {
      timer = setTimeout(() => {
        try { setClock(todayInChina()) } catch (error) { console.warn("更新签到日期失败", error) }
        schedule()
      }, msUntilNextChinaMidnight())
    }
    schedule()
    return () => { if (timer !== null) clearTimeout(timer) }
  }, [])
  return {
    day, completedRuns: checkin.completedRuns,
    work: sourceStatus(day, "work", items.filter(eligible), checkin),
    code: sourceStatus(day, "code", items.filter(item => item.site === "raccoon"), codeCheckin),
  }
}

function CheckinButton({ progress }: { progress: AccountCheckin }) {
  const { source, total, done, failed, running, status, checkInAll } = progress
  const name = sourceNames[source]
  const saving = total > 0 && !done && progress.completed + progress.awaitingStore === total
  const busy = running || saving
  const blocked = !total || busy || (source !== "code" && done)
  return <ZStack>
    <PressButton title={`${name} ${failed ? "重试签到" : done && source === "code" ? "核验签到" : "签到"}`} value={saving ? "正在更新签到记录" : status}
      disabled={blocked} action={checkInAll} hint={blocked ? undefined : done && source === "code" ? `核验 ${name} 今日积分到账并在需要时自动补领` : `仅签到 ${name} 今天还未签到的账户`}>
      <ZStack frame={{ width: layout.accountControlWidth, height: layout.hitTarget }} contentShape="rect" accessibilityHidden>
        <CheckinMark source={source} opacity={busy ? 0.3 : 1} />
      </ZStack>
    </PressButton>
    {busy ? <ProgressView controlSize="small" tint={source === "work" ? palette.blue : palette.green}
      allowsHitTesting={false} accessibilityHidden /> : (done || failed) &&
      <Image systemName={done ? "checkmark.circle.fill" : "arrow.clockwise.circle.fill"} font={12}
        symbolRenderingMode="monochrome" foregroundStyle={done ? palette.orange : palette.red}
        frame={{ width: 14, height: 14 }} background={{ style: palette.surface, shape: "circle" }} offset={{ x: 10, y: 9 }}
        allowsHitTesting={false} accessibilityHidden />}
  </ZStack>
}

function CheckinControls({ work, code }: { work: AccountCheckin; code: AccountCheckin }) {
  return <HStack spacing={0} fixedSize={{ horizontal: true, vertical: true }} padding={{ horizontal: layout.accountControlPadding }}
    background={{ style: calendarColors.day, shape: "capsule" }} {...nativeGlass("capsule")}
    overlay={<Outline radius={layout.hitTarget / 2} style={palette.rim} />}>
    <CheckinButton progress={work} />
    <Rectangle fill={palette.edgeStrong} frame={{ width: layout.accountControlDivider, height: 17 }} accessibilityHidden allowsHitTesting={false} />
    <CheckinButton progress={code} />
  </HStack>
}

type CheckinNotice = { text: string; tone: "red" | "orange" }

function checkinMessages(work: AccountCheckin, code: AccountCheckin): CheckinNotice[] {
  const messages = new Map([...work.errors, ...code.errors].map(error => [error.text, error.failure] as const))
  return [...messages].map(([text, failure]) => ({ text, tone: failure ? "red" : "orange" }))
}

// Keep every notice on one line, rotate cleanly in foreground when multiple exist, and allow tap to advance.
function NoticeLine({ notices }: { notices: CheckinNotice[] }) {
  const [index, setIndex] = useState(0)
  const signature = notices.map(notice => `${notice.tone}:${notice.text}`).join("|")
  const count = notices.length
  const active = count > 0 ? Math.min(index, count - 1) : 0
  const current = notices[active]

  useEffect(() => {
    setIndex(0)
  }, [signature])

  useEffect(() => {
    if (count < 2) return
    return foregroundInterval(() => {
      try { setIndex(value => (value + 1) % count) }
      catch (error) { console.warn("轮换日历提示失败", error) }
    }, 3500)
  }, [count, signature])

  if (!current) return <VStack />

  const line = <HStack spacing={6} frame={{ maxWidth: "infinity", alignment: "leading" }}>
    <Text font="caption" foregroundStyle={palette[current.tone]}
      lineLimit={1} truncationMode="tail" minScaleFactor={0.8}
      frame={{ maxWidth: "infinity", alignment: "leading" }}
      contentTransition="opacity" animation={{ animation: Animation.easeOut(0.26), value: `${active}:${current.text}` }}>
      {current.text}
    </Text>
    {count > 1 && <Text font={9} fontWeight="medium" monospacedDigit foregroundStyle={palette.muted} fixedSize>
      {`${active + 1}/${count}`}
    </Text>}
  </HStack>

  if (count < 2) {
    return <VStack spacing={0} frame={{ maxWidth: "infinity", alignment: "leading" }}
      accessibilityElement="combine" accessibilityLabel={current.text}>
      {line}
    </VStack>
  }

  return <PressButton title={current.text} value={`${active + 1}/${count}`} hint="轻点切换下一条提示"
    feedbackScale={false} action={() => setIndex(value => (value + 1) % count)}>
    {line}
  </PressButton>
}

export function CheckinCard({ display, demoCalendar, loadCalendar = fetchCheckinCalendar }: {
  display: ReturnType<typeof useCheckinDisplay>; demoCalendar?: CalendarResult[]; loadCalendar?: typeof fetchCheckinCalendar
}) {
  const { day, completedRuns, work: workStatus, code: codeStatus } = display
  const supported = workStatus.items, code = codeStatus.items
  const calendarCacheKey = demoCalendar ? "demo" : JSON.stringify([day, supported.map(account => [account.uid, accountCredentialVersion(account.uid)])])
  const calendarKey = JSON.stringify([calendarCacheKey, completedRuns])
  const cachedCalendar = calendarCache?.key === calendarCacheKey && calendarCache.loader === loadCalendar ? calendarCache : null
  const [calendar, setCalendar] = useState<CalendarState | null>(() => cachedCalendar
    ? { key: calendarKey, results: cachedCalendar.results }
    : null)

  useEffect(() => {
    let active = true
    if (demoCalendar || !supported.length) return
    const epoch = calendarCacheEpoch
    const cached = calendarCache
    const cacheTTL = cached?.hasError ? calendarErrorCacheTTL : calendarCacheTTL
    if (cached?.key === calendarCacheKey && cached.loader === loadCalendar && Date.now() - cached.at < cacheTTL) {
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
      // Cache failed results briefly (60s) to avoid hammering dead tokens; credential changes invalidate key immediately.
      const hasError = results.some(result => result.error)
      calendarCache = { key: calendarCacheKey, loader: loadCalendar, results, at: Date.now(), hasError }
      setCalendar({ key: calendarKey, results })
    }).catch(error => {
      if (active && epoch === calendarCacheEpoch)
        setCalendar({ key: calendarKey, results: supported.map(account => ({ uid: account.uid, error: message(error) })) })
    })
    return () => { active = false }
  }, [calendarKey, loadCalendar, demoCalendar])

  const calendarResults = demoCalendar ?? (calendar?.key === calendarKey ? calendar.results : null)
  const calendarFailed = calendarResults?.some(result => result.error) ?? false
  const calendarErrors = [...new Set(calendarResults?.map(result => formatCheckinError(result.error ?? "")).filter(Boolean) ?? [])]
  const cells = calendarCells(day, supported, calendarResults ?? [])
  const calendarIncomplete = !!supported.length && !!calendarResults &&
    (calendarResults.some(result => result.data?.incomplete) || cells.some(cell => cell.unknown))
  const codeCells = raccoonCalendarCells(day, code)
  const notices: CheckinNotice[] = []
  const seenNotices = new Set<string>()
  const addNotice = (text: string, tone: CheckinNotice["tone"]) => {
    if (!text || seenNotices.has(text)) return
    seenNotices.add(text)
    notices.push({ text, tone })
  }
  const reportedReasons = new Set([...workStatus.errors, ...codeStatus.errors].map(error => error.reason).filter(Boolean))
  for (const notice of checkinMessages(workStatus, codeStatus)) addNotice(notice.text, notice.tone)
  if (calendarFailed) {
    const freshErrors = calendarErrors.filter(error => !reportedReasons.has(error))
    if (freshErrors.length > 0) {
      for (const error of freshErrors) addNotice(`部分活动记录读取失败 · ${error}`, "orange")
    } else if (!reportedReasons.size) {
      addNotice("部分活动记录读取失败", "orange")
    }
  } else if (calendarIncomplete) {
    addNotice("部分活动记录未知", "orange")
  }
  const summary = checkinProgress(workStatus.completed + codeStatus.completed, workStatus.total + codeStatus.total,
    workStatus.running || codeStatus.running, workStatus.failed || codeStatus.failed)
  const { results: workResults } = workStatus
  const { results: codeResults } = codeStatus
  const seenResults = useRef({ work: workResults, code: codeResults })
  const [showCompletion, setShowCompletion] = useState(false)
  const isComplete = summary.done && !summary.running
  // The account snapshot can update after both operation states have settled.
  const awaitingStore = !summary.done && summary.total > 0 &&
    summary.completed + workStatus.awaitingStore + codeStatus.awaitingStore === summary.total
  useEffect(() => {
    if (!summary.running && !awaitingStore) {
      const previous = seenResults.current
      seenResults.current = { work: workResults, code: codeResults }
      const changed = [workResults === previous.work ? undefined : workResults,
        codeResults === previous.code ? undefined : codeResults]
      if (isComplete && changed.some(results => results && Object.values(results).some(result => !result.error))) {
        setShowCompletion(true)
        const timer = setTimeout(() => {
          try { setShowCompletion(false) }
          catch (error) { console.warn("隐藏签到完成提示失败", error) }
        }, 3000)
        return () => clearTimeout(timer)
      }
    }
    setShowCompletion(false)
  }, [summary.running, awaitingStore, isComplete, workResults, codeResults])

  const tint = summary.done || summary.running ? palette.orange : summary.failed ? palette.red : palette.muted
  const [year, month, date] = day.split("-").map(Number)
  const weekday = "日一二三四五六"[new Date(Date.UTC(year, month - 1, date)).getUTCDay()]
  const caption = isComplete && !showCompletion ? `${month} 月 ${date} 日 · 星期${weekday}` : summary.status
  return <VStack alignment="leading" spacing={6} padding={{ horizontal: 10, top: 8, bottom: 8 }}
    frame={{ maxWidth: "infinity", alignment: "leading" }}
    background={{ style: palette.orangeWash, shape: { type: "rect", cornerRadius: layout.radius } }}>
    <HStack spacing={6} frame={{ maxWidth: "infinity", maxHeight: 44 }}>
      <VStack alignment="leading" spacing={2} frame={{ maxWidth: "infinity", alignment: "leading" }}>
        <HStack alignment="center" spacing={5} accessibilityElement="ignore" accessibilityAddTraits="isHeader"
          accessibilityLabel={`${year}年${month}月签到日历`}>
          <ZStack frame={{ width: 14, height: 14 }} accessibilityHidden>
            <Circle fill={matrixTones.orange.ink} />
            <Image systemName="calendar" font={8} fontWeight="semibold" foregroundStyle={palette.band} />
          </ZStack>
          <Text font={15} fontWeight="bold" foregroundStyle={palette.ink} lineLimit={1}>{`${month} 月`}</Text>
          <Text font={10} fontWeight="medium" foregroundStyle={palette.muted} lineLimit={1}>{String(year)}</Text>
        </HStack>
        <HStack spacing={4}>
          <Text font={10} fontWeight="medium" monospacedDigit foregroundStyle={tint} lineLimit={1} minScaleFactor={0.8}
            accessibilityLabel={summary.status}>{caption}</Text>
          {!!supported.length && !calendarResults && <ProgressView controlSize="mini" accessibilityLabel="正在读取活动记录" />}
        </HStack>
      </VStack>
      <CheckinControls work={workStatus} code={codeStatus} />
    </HStack>
    <CalendarGrid day={day} cells={cells} codeCells={codeCells} workCount={supported.length} codeCount={code.length} />
    {notices.length > 0 && <NoticeLine notices={notices} />}
  </VStack>
}
