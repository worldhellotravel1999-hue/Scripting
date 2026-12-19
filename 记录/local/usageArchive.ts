import type { RequestRecord } from "./store"

export const dayMillis = 86_400_000
const chinaOffset = 8 * 3_600_000

export const chinaDayStart = (at: number) => Math.floor((at + chinaOffset) / dayMillis) * dayMillis - chinaOffset
export const chinaDate = (at: number) => new Date(at + chinaOffset).toISOString().slice(0, 10)
// One report, but Raccoon points are a different unit; keep its source in archives.
export const reportModelId = (model: string) => model.trim().replace(/^codebuddy:/, "raccoon:").replace(/^(cn|global):/, "").trim()

/** Sums the same fields `summarizeRequests` used to recompute from raw attempts. */
export type UsageAggregate = {
  requests: number
  credits: number
  creditSamples: number
  missingCredits: number
  tokens: number
  tokenSamples: number
  missingTokens: number
  success: number
  outcomes: number
  cacheHit: number
  cacheMiss: number
  cacheSamples: number
  latency: number
  latencySamples: number
}

/**
 * Attempts older than `throughAt` have been folded into `days`, so raw records before
 * that instant are ignored. This also makes an archive-then-records write order safe:
 * a failed records write cannot double count already archived attempts.
 */
export type UsageArchive = {
  throughAt: number
  days: Record<string, Record<string, UsageAggregate>>
}

export function emptyAggregate(): UsageAggregate {
  return {
    requests: 0, credits: 0, creditSamples: 0, missingCredits: 0,
    tokens: 0, tokenSamples: 0, missingTokens: 0,
    success: 0, outcomes: 0,
    cacheHit: 0, cacheMiss: 0, cacheSamples: 0,
    latency: 0, latencySamples: 0,
  }
}

const valid = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0
const count = (value: unknown) => valid(value) ? Math.floor(value) : 0

export function archiveThroughAt(value: unknown): number {
  if (!value || typeof value !== "object" || Array.isArray(value)) return 0
  const throughAt = (value as { throughAt?: unknown }).throughAt
  return valid(throughAt) ? throughAt : 0
}

export function addUsageRecord(target: UsageAggregate, record: RequestRecord): void {
  target.requests++
  // A rejected attempt is not billed; it still participates in the success rate.
  if (record.rejected !== true) {
    if (valid(record.creditsSpent)) {
      target.credits += record.creditsSpent
      target.creditSamples++
    } else target.missingCredits++
    if (valid(record.tokens)) {
      target.tokens += record.tokens
      target.tokenSamples++
    } else target.missingTokens++
    if (valid(record.cacheHitTokens) && valid(record.cacheMissTokens)) {
      target.cacheHit += record.cacheHitTokens
      target.cacheMiss += record.cacheMissTokens
      target.cacheSamples++
    }
  }
  if (typeof record.ok === "boolean") {
    target.outcomes++
    if (record.ok) target.success++
  }
  if (record.ok === true && valid(record.durationMs)) {
    target.latency += record.durationMs
    target.latencySamples++
  }
}

export function mergeUsageAggregate(target: UsageAggregate, source: UsageAggregate): void {
  target.requests += source.requests
  target.credits += source.credits
  target.creditSamples += source.creditSamples
  target.missingCredits += source.missingCredits
  target.tokens += source.tokens
  target.tokenSamples += source.tokenSamples
  target.missingTokens += source.missingTokens
  target.success += source.success
  target.outcomes += source.outcomes
  target.cacheHit += source.cacheHit
  target.cacheMiss += source.cacheMiss
  target.cacheSamples += source.cacheSamples
  target.latency += source.latency
  target.latencySamples += source.latencySamples
}

export function aggregateMetrics(aggregate: UsageAggregate) {
  const totalCache = aggregate.cacheHit + aggregate.cacheMiss
  return {
    credits: aggregate.creditSamples ? aggregate.credits : null,
    missingCredits: aggregate.missingCredits,
    tokens: aggregate.tokenSamples ? aggregate.tokens : null,
    missingTokens: aggregate.missingTokens,
    latency: aggregate.latencySamples ? aggregate.latency / aggregate.latencySamples : null,
    latencySamples: aggregate.latencySamples,
    success: aggregate.outcomes ? aggregate.success / aggregate.outcomes : null,
    cache: aggregate.cacheSamples && totalCache > 0 ? aggregate.cacheHit / totalCache : null,
  }
}

/** Same contract as the report's "one client request, final account attempt" view. */
export function dedupeRequests<T extends RequestRecord>(records: T[]): T[] {
  const latest = new Map<string, T>()
  const legacy: T[] = []
  for (const record of records) {
    if (record.requestId) latest.set(record.requestId, record)
    else legacy.push(record)
  }
  return [...legacy, ...latest.values()]
}

export function aggregateUsage(records: RequestRecord[]): UsageAggregate {
  const aggregate = emptyAggregate()
  for (const record of records) addUsageRecord(aggregate, record)
  return aggregate
}

export function archiveUsageRecords(days: Record<string, Record<string, UsageAggregate>>, records: RequestRecord[]): void {
  for (const record of records) {
    const key = reportModelId(record.model)
    if (!key) continue
    const day = chinaDate(record.at)
    const buckets = days[day] ?? (days[day] = {})
    const aggregate = buckets[key] ?? (buckets[key] = emptyAggregate())
    addUsageRecord(aggregate, record)
  }
}

export type Compaction = { archive: UsageArchive; kept: RequestRecord[]; changed: boolean }

/** Moves older details into day/model totals without splitting one client request from its retry. */
export function compactUsage(previous: RequestRecord[], archive: UsageArchive, limit: number, keepDays: number): Compaction {
  const records = previous.filter(entry => !!entry && Number.isFinite(entry.at) && entry.at >= 0
    && typeof entry.model === "string" && !!entry.model.trim())
  if (!records.length) return { archive, kept: [], changed: false }
  const latestAt = records.reduce((latest, entry) => Math.max(latest, entry.at), 0)
  const windowStart = chinaDayStart(latestAt) - Math.max(1, keepDays - 1) * dayMillis
  let cutoffAt = Math.max(archive.throughAt, windowStart)
  let kept = records.filter(entry => entry.at >= cutoffAt)
  const maxKept = Math.max(1, Math.floor(limit))
  if (kept.length > maxKept) {
    const ordered = kept.slice().sort((a, b) => a.at - b.at)
    cutoffAt = Math.max(cutoffAt, ordered[ordered.length - maxKept].at)
    kept = records.filter(entry => entry.at >= cutoffAt)
  }
  const older = records.filter(entry => entry.at >= archive.throughAt && entry.at < cutoffAt)
  const changed = cutoffAt !== archive.throughAt || older.length > 0
  if (!changed) return { archive, kept, changed: false }
  const next: UsageArchive = { throughAt: cutoffAt, days: archive.days }
  // Attempts for one client request share the same start time and ID; archive the final one only.
  archiveUsageRecords(next.days, dedupeRequests(older))
  return { archive: next, kept, changed: true }
}

export function archiveDayStart(day: string): number {
  const at = Date.parse(`${day}T00:00:00+08:00`)
  return Number.isFinite(at) ? at : NaN
}

function cleanAggregate(value: unknown): UsageAggregate {
  const aggregate = emptyAggregate()
  if (!value || typeof value !== "object" || Array.isArray(value)) return aggregate
  const input = value as Record<string, unknown>
  aggregate.requests = count(input.requests)
  aggregate.credits = valid(input.credits) ? input.credits : 0
  aggregate.creditSamples = count(input.creditSamples)
  aggregate.missingCredits = count(input.missingCredits)
  aggregate.tokens = valid(input.tokens) ? input.tokens : 0
  aggregate.tokenSamples = count(input.tokenSamples)
  aggregate.missingTokens = count(input.missingTokens)
  aggregate.success = count(input.success)
  aggregate.outcomes = count(input.outcomes)
  aggregate.cacheHit = valid(input.cacheHit) ? input.cacheHit : 0
  aggregate.cacheMiss = valid(input.cacheMiss) ? input.cacheMiss : 0
  aggregate.cacheSamples = count(input.cacheSamples)
  aggregate.latency = valid(input.latency) ? input.latency : 0
  aggregate.latencySamples = count(input.latencySamples)
  return aggregate
}

/** Storage can contain partially written or older payloads; never trust their shape. */
export function validArchive(value: unknown): UsageArchive {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { throughAt: 0, days: {} }
  const input = value as { throughAt?: unknown; days?: unknown }
  const throughAt = archiveThroughAt(value)
  const days: Record<string, Record<string, UsageAggregate>> = {}
  if (input.days && typeof input.days === "object" && !Array.isArray(input.days)) {
    for (const [day, models] of Object.entries(input.days as Record<string, unknown>)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !models || typeof models !== "object" || Array.isArray(models)) continue
      const buckets: Record<string, UsageAggregate> = {}
      for (const [rawKey, rawValue] of Object.entries(models as Record<string, unknown>)) {
        const key = reportModelId(rawKey)
        if (!key) continue
        const aggregate = cleanAggregate(rawValue)
        if (aggregate.requests > 0) {
          const existing = buckets[key]
          if (existing) mergeUsageAggregate(existing, aggregate)
          else buckets[key] = aggregate
        }
      }
      if (Object.keys(buckets).length) days[day] = buckets
    }
  }
  return { throughAt, days }
}
