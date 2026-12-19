import { useEffect, useMemo, useState } from "scripting"
import { chinaDate } from "../local/usageArchive"
import { saveUiPreferences, uiPreferences } from "../local/uiPreferences"
import { demoReport } from "./demoData"
import type { ModelActions } from "./Sync"

type DemoState = { workDay: string; codeDay: string; cloudSync: boolean; fixedUid: string }

// The dashboard owns the session so navigating back and forth keeps local choices.
export function useDemoSession(now: number, hasRealData: boolean) {
  const [state, setState] = useState<DemoState>({ workDay: "", codeDay: "", cloudSync: false, fixedUid: "" })
  const [dismissed, setDismissed] = useState(() => uiPreferences().demoDismissed)
  const setDemoDismissed = (value: boolean) => {
    setDismissed(value)
    if (uiPreferences().demoDismissed !== value) saveUiPreferences({ demoDismissed: value })
  }
  const exitDemo = () => setDemoDismissed(true)
  const enterDemo = () => { if (!hasRealData) setDemoDismissed(false) }
  // 首次无真实数据时默认展示演示；退出一次或出现真实数据后，不自动进入演示，但无数据时点启动可重新进入。
  useEffect(() => { if (hasRealData) exitDemo() }, [hasRealData])
  const active = !hasRealData && !dismissed
  const day = chinaDate(now)
  const report = useMemo(() => {
    if (!active) return null
    const data = demoReport(now)
    for (const item of data.items) {
      if (item.site === "cn" && state.workDay === day || item.site === "raccoon" && state.codeDay === day)
        item.checkedIn = day
    }
    return data
  }, [active, now, state.workDay, state.codeDay])
  if (!report) return { demo: null, exitDemo, enterDemo }

  const modelActions: ModelActions = {
    busy: false, notice: null, cloudSync: state.cloudSync, fixedUid: state.fixedUid, rotation: !state.fixedUid,
    async changeSync() { setState(previous => ({ ...previous, cloudSync: !previous.cloudSync })) },
    chooseAccount(account) {
      setState(previous => ({ ...previous, fixedUid: account?.uid ?? "" }))
      return true
    },
  }
  const operation = (key: "workDay" | "codeDay") => ({
    running: false, lastRun: null, completedRuns: 0,
    async checkInAll() { setState(previous => ({ ...previous, [key]: day })) },
  })
  return { demo: { report, modelActions, checkin: operation("workDay"), codeCheckin: operation("codeDay") }, exitDemo, enterDemo }
}
