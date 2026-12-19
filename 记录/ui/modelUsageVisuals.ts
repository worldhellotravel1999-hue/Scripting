import { Script } from "scripting"
import type { Account, ModelEntry, RequestRecord } from "../local/store"
import {
  addUsageRecord, aggregateMetrics, aggregateUsage, archiveDayStart, chinaDate, chinaDayStart, dayMillis,
  dedupeRequests, emptyAggregate, mergeUsageAggregate, reportModelId,
  type UsageAggregate, type UsageArchive,
} from "../local/usageArchive"
import { identifyModelBrand } from "./brands"

export { chinaDate, chinaDayStart, dayMillis, reportModelId }

export type ModelTotal = {
  key: string; id: string; name: string; requests: number
  credits: number | null; success: number | null; cache: number | null
  tokens: number | null; latency: number | null; balance: number | null; unlimited: boolean
  missingCredits?: number; missingTokens?: number; latencySamples?: number
}

const images = new Map<string, UIImage>()
export function brandImage(model: string, name: string): UIImage | null {
  const { logo } = identifyModelBrand(model, name)
  if (!logo) return null
  const cached = images.get(logo)
  if (cached) return cached
  const image = UIImage.fromFile(`${Script.directory}/${logo}`)
  if (image) images.set(logo, image)
  return image
}

export function brandInitials(name: string): string {
  const [first = "AI", second] = name.match(/[A-Za-z0-9\u4e00-\u9fff]+/g) ?? []
  return (second ? first.charAt(0) + second.charAt(0) : first.slice(0, 2)).toUpperCase()
}

// Normalized coordinates preserve zero; a missing credit total has no y coordinate.
export function relationPosition(row: Pick<ModelTotal, "requests" | "credits">, maxRequests: number, maxCredits: number): { x: number; y: number | null } {
  const x = maxRequests > 0 ? Math.max(0, Math.min(1, row.requests / maxRequests)) : 0
  const y = row.credits === null ? null : maxCredits > 0 ? Math.max(0, Math.min(1, row.credits / maxCredits)) : 0
  return { x, y }
}

export type RelationMarker = {
  key: string; row: ModelTotal; x: number; y: number; missing: boolean
}

export type RelationScale = { maxRequests: number; maxCredits: number; plotted: number; measured: number }

// Request and credit maxima over the models a plot can place.
export function relationScale(rows: ModelTotal[]): RelationScale {
  const visible = rows.filter(row => row.requests > 0)
  return {
    maxRequests: Math.max(1, ...visible.map(row => row.requests)),
    maxCredits: Math.max(0, ...visible.map(row => Math.max(0, row.credits ?? 0))),
    plotted: visible.length,
    measured: visible.filter(row => row.credits !== null).length,
  }
}

// Preserve one logo per model. The view separates missing credits from the true zero
// axis and dodges nearby icons with leader lines; it never substitutes one brand for another.
export function relationMarkers(rows: ModelTotal[]): RelationMarker[] {
  const visible = rows.filter(row => row.requests > 0)
  const { maxRequests, maxCredits } = relationScale(visible)
  return visible.map(row => {
    const { x, y } = relationPosition(row, maxRequests, maxCredits)
    return { key: row.key, row, x, y: y ?? 0, missing: y === null }
  })
}

const valid = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0
function total<T>(records: T[], get: (record: T) => unknown): number | null {
  let sum = 0
  for (const record of records) {
    const value = get(record)
    if (!valid(value)) return null
    sum += value
  }
  return Number.isFinite(sum) ? sum : null
}

export function reportRequests(records: RequestRecord[]): RequestRecord[] {
  return dedupeRequests(records)
}

export function recentModels(entries: RequestRecord[], _catalog: ModelEntry[], rows: ModelTotal[], limit = 3): ModelTotal[] {
  const latest = new Map<string, number>()
  for (const entry of entries) {
    const key = reportModelId(entry.model)
    latest.set(key, Math.max(latest.get(key) ?? -Infinity, entry.at))
  }
  return rows.filter(row => latest.has(row.key)).slice().sort((a, b) =>
    latest.get(b.key)! - latest.get(a.key)! || a.name.localeCompare(b.name, "zh-CN")).slice(0, Math.max(0, limit))
}

const dailyWindow = 7

function reportCatalog(catalog: ModelEntry[], items: Account[]) {
  const accountsByUid = new Map(items.map(item => [item.uid, item]))
  const models = new Map<string, { display: ModelEntry; accounts: Map<string, Account> }>()
  for (const entry of catalog) {
    const key = reportModelId(`${entry.realm}:${entry.id}`)
    let model = models.get(key)
    if (!model) {
      model = { display: entry, accounts: new Map() }
      models.set(key, model)
    } else if (entry.realm === "cn") {
      model.display = entry
    }
    for (const uid of entry.uids) {
      const account = accountsByUid.get(uid)
      if (account && (account.site === "raccoon" ? "raccoon" : account.site === "cn" ? "cn" : "global") === entry.realm) {
        model.accounts.set(uid, account)
      }
    }
  }
  return models
}

function mergedAggregate(current: UsageAggregate | null | undefined, source: UsageAggregate): UsageAggregate {
  const aggregate = current ?? emptyAggregate()
  mergeUsageAggregate(aggregate, source)
  return aggregate
}

/**
 * `archive` holds attempts older than the rolling detail window. Both sources are disjoint
 * by `throughAt`, so counts can be summed without double counting retries.
 */
export function dailyUsage(entries: RequestRecord[], catalog: ModelEntry[], from: number, now: number,
  items: Account[] = [], archive?: UsageArchive) {
  const last = chinaDayStart(now)
  const first = Math.max(last - (dailyWindow - 1) * dayMillis, chinaDayStart(from))
  const days = Array.from({ length: 1 + (last - first) / dayMillis }, (_, index) => first + index * dayMillis)
  const counts = new Map<string, number[]>()
  const requestsByModel = new Map<string, RequestRecord[][]>()
  const aggregatesByModel = new Map<string, (UsageAggregate | null)[]>()
  const balanceByModel = new Map<string, (number | null)[]>()
  const totals = days.map(() => 0)
  let maxCount = 0
  const start = Math.max(first, from)
  for (const entry of entries) {
    if (!(entry.at >= start && entry.at <= now)) continue
    const index = Math.round((chinaDayStart(entry.at) - first) / dayMillis)
    if (index < 0 || index >= days.length) continue
    const key = reportModelId(entry.model)
    let row = counts.get(key)
    if (!row) { row = days.map(() => 0); counts.set(key, row) }
    let requests = requestsByModel.get(key)
    if (!requests) {
      requests = days.map(() => [])
      requestsByModel.set(key, requests)
    }
    requests[index].push(entry)
    let aggregates = aggregatesByModel.get(key)
    if (!aggregates) { aggregates = days.map(() => null); aggregatesByModel.set(key, aggregates) }
    let aggregate = aggregates[index]
    if (!aggregate) { aggregate = emptyAggregate(); aggregates[index] = aggregate }
    addUsageRecord(aggregate, entry)
    totals[index]++
    row[index]++
    maxCount = Math.max(maxCount, row[index])
  }
  if (archive) {
    for (const [day, models] of Object.entries(archive.days)) {
      const dayAt = archiveDayStart(day)
      if (!(dayAt >= start && dayAt <= last)) continue
      const index = Math.round((dayAt - first) / dayMillis)
      if (index < 0 || index >= days.length) continue
      for (const [key, aggregate] of Object.entries(models)) {
        if (!(aggregate.requests > 0)) continue
        let row = counts.get(key)
        if (!row) { row = days.map(() => 0); counts.set(key, row) }
        let aggregates = aggregatesByModel.get(key)
        if (!aggregates) { aggregates = days.map(() => null); aggregatesByModel.set(key, aggregates) }
        aggregates[index] = mergedAggregate(aggregates[index], aggregate)
        row[index] += aggregate.requests
        totals[index] += aggregate.requests
        maxCount = Math.max(maxCount, row[index])
      }
    }
  }
  const dates = days.map(chinaDate)
  for (const [id, model] of reportCatalog(catalog, items)) {
    const linked = [...model.accounts.values()]
    if (!linked.length) continue
    const series = dates.map((date, index) => total(linked, account => {
      const at = account.updatedAt
      if (typeof at === "number" && at <= now && new Date(at + 8 * 3_600_000).getTime() === at + 8 * 3_600_000 && chinaDate(at) === date) {
        return account.credits
      }
      const history = Array.isArray(account.balanceHistory) ? account.balanceHistory : []
      const snapshot = history.find(point => point?.day === date && point.at <= now)
      return snapshot?.credits ?? (at === undefined && index === dates.length - 1 ? account.credits : undefined)
    }))
    balanceByModel.set(id, series)
  }
  return { days, counts, totals, maxCount, requestsByModel, aggregatesByModel, balanceByModel, from, now }
}

export function dailyModelMetrics(activity: ReturnType<typeof dailyUsage>, key: string) {
  const { days, requestsByModel, aggregatesByModel, balanceByModel, from, now } = activity
  const requests = requestsByModel.get(key)
  const aggregates = aggregatesByModel.get(key)
  const missingRequestMetrics = { credits: null, missingCredits: 0, tokens: null, missingTokens: 0,
    latency: null, latencySamples: 0, success: null, cache: null }
  const daily = days.map((_, index) => {
    const aggregate = aggregates?.[index]
    const balance = balanceByModel.get(key)?.[index] ?? null
    if (aggregate && aggregate.requests > 0) return { ...aggregateMetrics(aggregate), balance }
    return balance === null ? null : { ...missingRequestMetrics, balance }
  })
  const yesterdayIndex = days.length - 2
  const yesterdayStart = chinaDayStart(now) - dayMillis
  const rawYesterday = requests?.[yesterdayIndex]
  const yesterdayByNow = from <= yesterdayStart
    ? rawYesterday?.filter(record => record.at <= now - dayMillis)
    : undefined
  // Raw detail is authoritative for the same-time comparison; archived days have no raw rows left.
  let yesterdayAggregate: UsageAggregate | null = null
  if (from <= yesterdayStart) {
    if (yesterdayByNow?.length) yesterdayAggregate = aggregateUsage(yesterdayByNow)
    else if (!rawYesterday?.length && aggregates?.[yesterdayIndex]?.requests)
      yesterdayAggregate = { ...aggregates![yesterdayIndex]! }
  }
  const yesterdayRequests = yesterdayAggregate && yesterdayAggregate.requests ? aggregateMetrics(yesterdayAggregate) : null
  const yesterdayBalance = daily.length > 1 ? daily[daily.length - 2]?.balance ?? null : null
  const yesterday = yesterdayRequests ? { ...yesterdayRequests, balance: yesterdayBalance }
    : yesterdayBalance === null ? null : { ...missingRequestMetrics, balance: yesterdayBalance }
  return { daily, yesterday }
}

// Strip only separate platform tags. Preserve model names such as Qwen3 Coder and Code Llama.
function reportName(name: string | undefined, id: string) {
  const bare = (value: string) => value.trim()
    .replace(/^(?:raccoon|codebuddy|workbuddy)\s*[:：]\s*/i, "")
    .replace(/(?:\s*(?:[·•|｜]|\s[-–—]\s|[（(【\[])\s*(?:work|code|cord)(?:\s*buddy)?\s*[）)】\]]?)+$/i, "")
    .trim()
  return bare(name ?? "") || bare(id) || "未标记模型"
}

export function summarizeModels(entries: RequestRecord[], catalog: ModelEntry[], items: Account[] = [],
  archive?: UsageArchive, from = -Infinity, now = Infinity): ModelTotal[] {
  const aggregates = new Map<string, UsageAggregate>()
  for (const entry of entries) {
    const id = reportModelId(entry.model)
    let aggregate = aggregates.get(id)
    if (!aggregate) { aggregate = emptyAggregate(); aggregates.set(id, aggregate) }
    addUsageRecord(aggregate, entry)
  }
  if (archive) {
    for (const [day, models] of Object.entries(archive.days)) {
      const dayAt = archiveDayStart(day)
      if (!(dayAt >= from && dayAt <= now)) continue
      for (const [id, aggregate] of Object.entries(models)) {
        if (!(aggregate.requests > 0)) continue
        const target = aggregates.get(id)
        if (target) mergeUsageAggregate(target, aggregate)
        else aggregates.set(id, { ...aggregate })
      }
    }
  }
  const models = reportCatalog(catalog, items)
  return [...aggregates].map(([id, aggregate]): ModelTotal => {
    const model = models.get(id)
    const balances = model ? [...model.accounts.values()].map(account => account.credits) : []
    const unlimited = balances.includes(-1)
    return {
      key: id, id: id.replace(/^raccoon:(?:sn-)?/i, "sn:"), name: reportName(model?.display.name, id), requests: aggregate.requests,
      ...aggregateMetrics(aggregate),
      balance: balances.length && !unlimited ? total(balances, value => value) : null,
      unlimited,
    }
  }).sort((a, b) => b.requests - a.requests || a.name.localeCompare(b.name, "zh-CN"))
}
