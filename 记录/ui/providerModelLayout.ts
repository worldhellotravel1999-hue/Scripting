import { resolveChartModelPrice, type Offer, type Price } from "../local/modelPricing"
import type { Account, ModelEntry, ModelRealm } from "../local/store"
import { identifyModelBrand } from "./brands"
import { calendarMonth } from "./calendarLayout"

export type ModelProvider = "workbuddy" | "raccoon"
export type ModelFilterMode = "freeFirst" | "all" | "rateAsc" | "freeOnly"
export type ProviderRoute = { key: string; realm: ModelRealm; uids: string[] }
export type ProviderModel = ModelEntry & { key: string; routes: ProviderRoute[]; price?: Price }
export const providerTreeColumns = 2
export const providerTreeRowHeight = 33
export const providerTreeColumnGap = 8
export const providerTreeLead = 8

// Both model and account views share this height with comfortable vertical room.
export function providerViewportHeight(day: string): number {
  const { weeks } = calendarMonth(day)
  return Math.max(204, 1 + providerTreeLead + (weeks + 1) * providerTreeRowHeight)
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

/** One visual node per exact real ID inside a provider; all actual routes and per-account offers stay distinct. */
export function providerModelEntries(
  provider: ModelProvider,
  catalog: ModelEntry[],
  items: Account[],
  uid?: string,
  now = Date.now(),
  preferredUid?: string,
): ProviderModel[] {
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
    let entryOffers: Record<string, Offer> | undefined
    if (entry.offers) {
      for (const id of uids) {
        const offer = entry.offers[id]
        if (offer) {
          entryOffers ??= {}
          entryOffers[id] = offer
        }
      }
    }
    const key = entry.realm === "raccoon" ? `sn:${entry.id.replace(/^sn-/i, "")}` : `${entry.realm}:${entry.id}`
    const previous = result.get(entry.id)
    if (previous) {
      const route = previous.routes.find(route => route.key === key)
      if (route) route.uids = [...new Set([...route.uids, ...uids])]
      else previous.routes.push({ key, realm: entry.realm, uids })
      if (entryOffers) previous.offers = { ...previous.offers, ...entryOffers }
      // The canonical display identity is deterministic even when catalog order changes.
      previous.routes.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
      const primary = previous.routes[0]
      previous.key = primary.key; previous.realm = primary.realm; previous.uids = primary.uids
      continue
    }
    result.set(entry.id, {
      id: entry.id,
      realm: entry.realm,
      name: typeof entry.name === "string" && entry.name.trim() ? entry.name : entry.id,
      uids,
      key,
      routes: [{ key, realm: entry.realm, uids }],
      ...(entryOffers ? { offers: entryOffers } : {}),
    })
  }
  const list = [...result.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  for (const model of list) {
    const allUids = [...new Set(model.routes.flatMap(route => route.uids))]
    const price = resolveChartModelPrice(model.offers, allUids, now, preferredUid)
    if (price) model.price = price
  }
  return list
}

export function filterAndSortProviderModels(models: ProviderModel[], mode: ModelFilterMode): ProviderModel[] {
  const compareId = (a: ProviderModel, b: ProviderModel) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  if (mode === "all") return models
  const filtered = mode === "freeOnly"
    ? models.filter(item => item.price !== undefined && (item.price.limited || item.price.rate === 0))
    : [...models]
  return filtered.sort((a, b) => {
    const pa = a.price, pb = b.price
    const freeA = pa !== undefined && (pa.limited || pa.rate === 0)
    const freeB = pb !== undefined && (pb.limited || pb.rate === 0)
    if (mode === "freeFirst" || mode === "freeOnly") {
      if (freeA !== freeB) return freeA ? -1 : 1
      if (freeA && freeB && Boolean(pa?.limited) !== Boolean(pb?.limited)) {
        return pa?.limited ? -1 : 1
      }
      if (mode === "freeFirst" && !freeA && !freeB) {
        const ra = pa?.rate ?? Number.POSITIVE_INFINITY
        const rb = pb?.rate ?? Number.POSITIVE_INFINITY
        if (ra !== rb) return ra - rb
      }
      return compareId(a, b)
    }
    // rateAsc
    const ra = pa?.rate ?? Number.POSITIVE_INFINITY
    const rb = pb?.rate ?? Number.POSITIVE_INFINITY
    if (ra !== rb) return ra - rb
    if (Boolean(pa?.limited) !== Boolean(pb?.limited)) return pa?.limited ? -1 : 1
    return compareId(a, b)
  })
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
