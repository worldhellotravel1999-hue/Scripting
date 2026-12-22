import { useEffect, useRef, useState } from "scripting"
import { accounts, todayInChina, type Account } from "../local/store"
import { checkinRaccoon, RaccoonManualClaimRequiredError } from "../local/raccoon"
import { openRaccoonWebCheckin } from "../local/raccoonWebLogin"
import { calendarDates } from "./calendarLayout"
import { refreshBalanceAfterMutation } from "./balanceRefresh"

type Outcome = { error?: string; balanceError?: string }
const message = (error: unknown) => error instanceof Error ? error.message : "操作未成功，请重试"
export function useRaccoonCheckin() {
  const [running, setRunning] = useState(false)
  const [lastRun, setLastRun] = useState<{ day: string; results: Record<string, Outcome> } | null>(null)
  const lock = useRef(false), active = useRef(true)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  async function checkInAll() {
    if (lock.current) return
    const day = todayInChina()
    const allRaccoon = accounts().filter(item => item.site === "raccoon")
    if (!allRaccoon.length) return
    const pending = allRaccoon.filter(item => item.checkedIn !== day)
    const forceVerify = pending.length === 0
    const targets = forceVerify ? allRaccoon : pending
    lock.current = true
    setRunning(true)
    setLastRun({ day, results: {} })
    try {
      for (const item of targets) {
        if (!active.current || day !== todayInChina()) break
        const current = accounts().find(account => account.uid === item.uid)
        if (!current || current.site !== "raccoon" || (!forceVerify && current.checkedIn === day)) continue
        const result: Outcome = {}
        try {
          try {
            await checkinRaccoon(item.uid, { force: forceVerify })
          } catch (error) {
            if (error instanceof RaccoonManualClaimRequiredError) {
              const claimed = await openRaccoonWebCheckin(item.uid)
              if (!claimed) throw new Error("今日积分尚未领取成功，请点击小浣熊图标重试")
            } else {
              throw error
            }
          }
          try { await refreshBalanceAfterMutation(item.uid) } catch (error) { result.balanceError = message(error) }
        } catch (error) { result.error = message(error) }
        if (active.current) setLastRun(previous => ({ day, results: { ...previous?.results, [item.uid]: result } }))
      }
    } finally {
      lock.current = false
      if (active.current) setRunning(false)
    }
  }
  return { running, lastRun, checkInAll }
}

// Only confirmed local check-ins are green. No WorkBuddy activity endpoint is read,
// and missing/old dates are not invented as signed or failed.
export function raccoonCalendarCells(day: string, items: Account[]) {
  const supported = items.filter(item => item.site === "raccoon")
  return calendarDates(day).map(date => {
    const signed = date <= day ? supported.filter(item => item.checkedIn === date || item.checkinDays?.includes(date)).length : 0
    return { date, future: date > day, signed, all: supported.length > 0 && signed === supported.length }
  })
}

