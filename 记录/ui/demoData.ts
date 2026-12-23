import type { Offer } from "../local/modelPricing"
import type { Account, ModelEntry, RequestRecord } from "../local/store"
import type { CheckinCalendarData } from "../local/upstream"
import { chinaDate, dayMillis } from "../local/usageArchive"
import { calendarDates } from "./calendarLayout"

export type DemoReport = {
  entries: RequestRecord[]; catalog: ModelEntry[]; items: Account[]
  calendar: { uid: string; data: CheckinCalendarData }[]
}

// The directory, account details and charts share the same model routes and request history.
export function demoReport(now: number): DemoReport {
  const day = chinaDate(now)
  const dates = calendarDates(day)
  const items: Account[] = [
    { uid: "demo-cn-01", nickname: "A · 演示账号", site: "cn", enterpriseId: "", credits: 8420, total: 12000, checkedIn: day },
    { uid: "demo-cn-02", nickname: "B · 演示账号", site: "cn", enterpriseId: "", credits: 3210, total: 10000 },
    { uid: "demo-global-01", nickname: "C · 演示账号", site: "intl", enterpriseId: "", credits: 5400, total: 8000 },
    { uid: "demo-code-01", nickname: "D · 演示账号", site: "raccoon", enterpriseId: "", credits: 1860, total: 3000, checkedIn: day },
    { uid: "demo-code-02", nickname: "E · 演示账号", site: "raccoon", enterpriseId: "", credits: 760, total: 2000 },
  ]
  const calendar: DemoReport["calendar"] = []
  items.forEach((item, index) => {
    item.updatedAt = now
    item.balanceHistory = Array.from({ length: 7 }, (_, i) => {
      const at = now - (6 - i) * dayMillis
      return { day: chinaDate(at), at, credits: item.credits! + [2000, 1760, 1420, 1140, 720, 400, 0][i] / (index + 1) }
    })
    if (item.site === "raccoon") {
      item.checkinDays = dates.filter((date, i) => date < day && (i + index) % 4 < 2)
    } else if (item.site === "cn") {
      calendar.push({ uid: item.uid, data: { heatmap: dates.map((date, i) => ({
        date, score: date <= day && (date === day || (i + index) % 5 < 3) ? 1 : 0,
      })) } })
    }
  })

  const catalog: ModelEntry[] = []
  const entries: RequestRecord[] = []
  function addModel(id: string, name: string, owner: Account, counts: number[], cost: number, offer?: Offer) {
    const realm = owner.site === "raccoon" ? "raccoon" : owner.site === "cn" ? "cn" : "global"
    const model = realm === "raccoon" ? `sn:${id.replace(/^sn-/i, "")}` : `${realm}:${id}`
    catalog.push({ id, name, realm, uids: [owner.uid], ...(offer ? { offers: { [owner.uid]: offer } } : {}) })
    counts.forEach((count, offset) => {
      for (let i = 0; i < count; i++) entries.push({
        at: now - (counts.length - 1 - offset) * dayMillis, model, accountUid: owner.uid,
        ok: id !== "deepseek-v4.1" || i % 4 !== 2, tokens: 1200 + i * 210, durationMs: 760 + i * 120,
        creditsSpent: cost + i * 0.015, cacheHitTokens: 300 + i * 30, cacheMissTokens: 600 + i * 45,
      })
    })
  }
  const [a, b, c, d, e] = items
  addModel("glm-5.2", "GLM-5.2", a, [1, 4, 1, 3, 6, 4, 7], 0.18, {
    base: 1,
    promotions: [{ priority: 10, rate: 0, label: "限时免费体验", until: now + 7 * dayMillis, note: "活动期间不消耗账户积分" }],
  })
  addModel("qwen3-max", "Qwen3 Max", a, [0, 2, 1, 0, 2, 1, 2], 0.26, { base: 0.5 })
  addModel("deepseek-v4.1", "DeepSeek V4.1", b, [0, 1, 0, 5, 2, 4, 3], 0.76, { base: 1 })
  addModel("doubao-pro", "Doubao Pro", b, [1, 0, 2, 0, 1, 0, 1], 0.14, { base: 0 })
  addModel("kimi-k3", "Kimi K3", c, [2, 1, 0, 1, 0, 2, 2], 0.45, {
    base: 1.5,
    promotions: [{ priority: 5, rate: 0, label: "国际站限时免费", until: now + 5 * dayMillis }],
  })
  addModel("gemini-2.5-pro", "Gemini 2.5 Pro", c, [0, 1, 0, 2, 0, 1, 1], 0.54, { base: 2 })
  addModel("qwen3-coder", "Qwen3 Coder", d, [2, 3, 1, 2, 4, 2, 5], 0.32)
  addModel("deepseek-v3", "DeepSeek V3", d, [0, 2, 1, 0, 2, 0, 1], 0.22)
  addModel("glm-4.6", "GLM-4.6", e, [1, 0, 1, 0, 1, 3, 2], 0.21)
  addModel("kimi-k2", "Kimi K2", e, [1, 0, 0, 1, 2, 0, 1], 0.39)
  return { items, calendar, catalog, entries: entries.sort((left, right) => left.at - right.at) }
}
