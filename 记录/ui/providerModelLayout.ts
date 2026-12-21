import type { Account, ModelEntry, ModelRealm } from "../local/store"
import { identifyModelBrand } from "./brands"
import { calendarMonth } from "./calendarLayout"

export type ModelProvider = "workbuddy" | "raccoon"
export type ProviderRoute = { key: string; realm: ModelRealm; uids: string[] }
export type ProviderModel = ModelEntry & { key: string; routes: ProviderRoute[] }
export const providerTreeColumns = 2
export const providerTreeRowHeight = 32
export const providerTreeColumnGap = 8
export const providerTreeLead = 8

// Both model and account views share this height with comfortable vertical room.
export function providerViewportHeight(day: string): number {
  const { weeks } = calendarMonth(day)
  return Math.max(198, 1 + providerTreeLead + (weeks + 1) * providerTreeRowHeight)
}

// Reuse existing brand recognition; the four colors are existing theme colors,
// not upstream/provider identities. Unknown brands get a stable, non-random tone.
export function providerModelTone(model: ProviderModel): number {
  const brand = identifyModelBrand(model.id, model.name).id
  const groups: Record<string, number> = { deepseek: 0, google: 0, meta: 0, openai: 1, zhipu: 1,
    anthropic: 2, mistral: 2, moonshot: 2, alibaba: 3, minimax: 3, bytedance: 3 }
  if (groups[brand] !== undefined) return groups[brand]
  return [...model.key].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 0) % 4
}

export const accountModelRealm = (site: Account["site"]): ModelRealm | null =>
  site === "raccoon" ? "raccoon" : site === "cn" ? "cn" : site === "intl" || site === "workbuddy" ? "global" : null

// Match the displayed accounts against current storage so deleted accounts and old realms disappear.
// Viewing a saved catalogue is independent of HTTP access and credential renewal.
export function eligibleProviderAccounts(items: Account[], current: Account[]): Account[] {
  const requested = new Map(items.map(item => [item.uid, accountModelRealm(item.site)]))
  return current.filter(item => requested.get(item.uid) === accountModelRealm(item.site))
}

function visualModelGroupKey(id: string, displayName: string): string {
  const normalized = displayName.trim().toLowerCase().replace(/[\s_-]+/g, "")
  return normalized || id.trim().toLowerCase()
}

/** One visual node per unique display model inside a provider (merges duplicate display variants like hy4); all routes stay distinct. */
export function providerModelEntries(provider: ModelProvider, catalog: ModelEntry[], items: Account[], uid?: string): ProviderModel[] {
  const realms: ModelRealm[] = provider === "raccoon" ? ["raccoon"] : ["cn", "global"]
  const owners = new Set(items.filter(item => /^[\w-]{1,64}$/.test(item.uid) &&
    (uid === undefined || uid === item.uid) && realms.includes(accountModelRealm(item.site)!))
    .map(item => `${accountModelRealm(item.site)}:${item.uid}`))
  const result = new Map<string, ProviderModel>()
  for (const entry of catalog) {
    if (!entry || !realms.includes(entry.realm) || typeof entry.id !== "string" ||
      !(entry.realm === "raccoon" ? /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/ : /^[A-Za-z0-9._-]+$/).test(entry.id) ||
      !Array.isArray(entry.uids)) continue
    const uids = [...new Set(entry.uids.filter(id => typeof id === "string" && owners.has(`${entry.realm}:${id}`)))]
    if (!uids.length) continue
    const displayName = typeof entry.name === "string" && entry.name.trim() ? entry.name.trim() : entry.id
    const groupKey = visualModelGroupKey(entry.id, displayName)
    const key = entry.realm === "raccoon" ? `sn:${entry.id.replace(/^sn-/i, "")}` : `${entry.realm}:${entry.id}`
    const previous = result.get(groupKey)
    if (previous) {
      const route = previous.routes.find(route => route.key === key)
      if (route) route.uids = [...new Set([...route.uids, ...uids])]
      else previous.routes.push({ key, realm: entry.realm, uids })
      // The canonical display identity is deterministic even when catalog order changes.
      previous.routes.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
      const primary = previous.routes[0]
      previous.key = primary.key; previous.realm = primary.realm
      previous.uids = [...new Set(previous.routes.flatMap(r => r.uids))]
      continue
    }
    result.set(groupKey, { id: entry.id, realm: entry.realm,
      name: displayName,
      uids, key, routes: [{ key, realm: entry.realm, uids }] })
  }
  return [...result.values()].sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

// Pure identity partition only. Native stacks own every node's placement;
// the vertical window never slices, pages or drops catalogue items.
export function providerModelLayout(models: ProviderModel[], requestedOffset = 0) {
  const count = models.length
  const offset = count && Number.isFinite(requestedOffset) ? ((Math.floor(requestedOffset) % count) + count) % count : 0
  const columnCount = Math.min(providerTreeColumns, count)
  const rows = columnCount ? Math.ceil(count / columnCount) : 0
  const ordered = models.map((_, index) => models[(index + offset) % count])
  let cursor = 0
  const columns = Array.from({ length: columnCount }, (_, column) => {
    const length = Math.floor(count / columnCount) + (column < count % columnCount ? 1 : 0)
    const entries = ordered.slice(cursor, cursor + length)
    cursor += length
    return entries.map((model, row) => ({ key: model.key, model, tone: providerModelTone(model), column, row }))
  })
  const nodes = columns.flat()
  return { offset, rows, rowHeight: providerTreeRowHeight, nodes, columns }
}
