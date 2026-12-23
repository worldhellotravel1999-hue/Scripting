export type PromotionWindow = { start: number; end: number }

export type Promotion = {
  priority: number
  rate?: number
  factor?: number
  label?: string
  note?: string
  from?: number
  until?: number
  daily?: PromotionWindow[]
}

export type Offer = {
  base?: number
  limited?: boolean
  promotions?: Promotion[]
}

export type Price = {
  rate: number
  limited: boolean
  base?: number
  promotion?: Promotion
  varied?: boolean
}

const limitedLabel = /^(限时免费|限時免費|限免|limited[- ]time free)$/i
const freeLabel = /^(免费|免費|free|0\s*积分)$/i

export function formatRate(rate: number): string {
  if (!Number.isFinite(rate)) return "0"
  return String(Number(rate.toPrecision(6)))
}

function rateOf(raw: unknown): number | undefined {
  if (typeof raw === "number") return Number.isFinite(raw) && raw >= 0 ? raw : undefined
  if (typeof raw !== "string") return undefined
  const match = raw.trim().match(/^[x×]?\s*(\d+(?:\.\d+)?)\s*[x×]?(?:\s*(?:credits?|points?|倍|积分))?$/i)
  if (match && Number.isFinite(Number(match[1]))) return Number(match[1])
  return undefined
}

function minuteOf(raw: unknown): number {
  const match = typeof raw === "string" && raw.match(/^(\d|[01]\d|2[0-3]):([0-5]\d)$/)
  return match ? Number(match[1]) * 60 + Number(match[2]) : -1
}

// 只缓存计费与活动时段定义。跨午夜或分时段优惠在展示时按当前时间动态结算。
export function catalogPromotions(raw: unknown): Map<string, Promotion[]> {
  const byId = new Map<string, Promotion[]>()
  for (const promo of Array.isArray(raw) ? raw : []) {
    if (!Array.isArray(promo?.modelIds)) continue
    // 即使活动已停用或时段无法解析，也记录空数组，避免回退到可能已过期的静态徽章。
    const ids = promo.modelIds.filter((id: unknown): id is string => typeof id === "string")
    for (const id of ids) if (!byId.has(id)) byId.set(id, [])
    if (promo.enabled !== true) continue
    const sc = promo.schedule
    const from = sc?.validFrom ? Date.parse(sc.validFrom) : undefined
    const until = sc?.validUntil ? Date.parse(sc.validUntil) : undefined
    if (Number.isNaN(from) || Number.isNaN(until)) continue
    let daily: PromotionWindow[] | undefined
    if (sc?.daily != null && !Array.isArray(sc.daily)) continue
    if (sc?.daily?.length) {
      if (sc.timezone && sc.timezone !== "Asia/Shanghai") continue
      daily = []
      for (const slot of sc.daily) {
        const start = minuteOf(slot?.start), end = minuteOf(slot?.end)
        if (start >= 0 && end >= 0 && start !== end) daily.push({ start, end })
      }
      if (!daily.length) continue
    }
    const item: Promotion = {
      priority: Number(promo.priority) || 0,
      ...(from !== undefined ? { from } : {}),
      ...(until !== undefined ? { until } : {}),
      ...(daily ? { daily } : {}),
      ...(rateOf(promo.discount?.discountedCredits) !== undefined ? { rate: rateOf(promo.discount?.discountedCredits) } : {}),
      ...(rateOf(promo.discount?.factor) !== undefined ? { factor: rateOf(promo.discount?.factor) } : {}),
      ...(typeof promo.badge?.label === "string" && promo.badge.label.trim() ? { label: promo.badge.label.trim() } : {}),
      ...(typeof promo.hover?.textZh === "string" && promo.hover.textZh.trim() ? { note: promo.hover.textZh.trim() } : {}),
    }
    for (const id of ids) byId.get(id)?.push(item)
  }
  return byId
}

export function catalogOffer(credits: unknown, tags: unknown, promotions?: Promotion[]): Offer | undefined {
  const labels = Array.isArray(tags) && !promotions
    ? tags.map(tag => String(tag).replace(/^badge:/i, "").trim()).filter(Boolean)
    : []
  if (typeof credits === "string" && credits.trim()) labels.push(credits.trim())
  const limited = !promotions && labels.some(label => limitedLabel.test(label))
  const free = labels.some(label => freeLabel.test(label))
  const base = rateOf(credits) ?? (free ? 0 : undefined)
  if (base === undefined && !limited && !promotions?.length) return undefined
  return {
    ...(base !== undefined ? { base } : {}),
    ...(limited ? { limited: true } : {}),
    ...(promotions?.length ? { promotions } : {}),
  }
}

export function hasValidOffer(offer: unknown): offer is Offer {
  if (!offer || typeof offer !== "object" || Array.isArray(offer)) return false
  const rec = offer as Offer
  return (typeof rec.base === "number" && Number.isFinite(rec.base) && rec.base >= 0)
    || rec.limited === true
    || (Array.isArray(rec.promotions) && rec.promotions.length > 0)
}

function promotionActive(promo: Promotion, now: number): boolean {
  if (promo.from != null && now < promo.from || promo.until != null && now >= promo.until) return false
  if (!promo.daily?.length) return true
  const minutes = (Math.floor(now / 60_000) + 480) % 1440
  return promo.daily.some(({ start, end }) =>
    start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end)
}

export function currentOfferPrice(offer: Offer, now: number): Price | undefined {
  const { base, promotions } = offer
  let promotion: Promotion | undefined
  for (const item of promotions ?? []) {
    if ((!promotion || item.priority > promotion.priority) && promotionActive(item, now)) promotion = item
  }
  const factor = promotion?.factor
  const promoRate = promotion?.rate ?? (factor === 0 ? 0
    : factor != null && base != null ? Number((base * factor).toPrecision(12)) : undefined)
  const label = promotion?.label?.trim() ?? ""
  const limited = Boolean(offer.limited || promoRate === 0 || promoRate == null && (limitedLabel.test(label) || freeLabel.test(label)))
  const rate = limited ? 0 : promoRate ?? base
  if (rate == null || !Number.isFinite(rate) || rate < 0) return undefined
  return {
    rate,
    limited,
    ...(base !== undefined ? { base } : {}),
    ...(promotion ? { promotion } : {}),
  }
}

// 严格一路由报价（用于 /v1/models）：所有可用账号的生效报价一致时返回。
export function modelPrice(offers: Record<string, Offer> | undefined, uids: string[], now: number): Price | undefined {
  if (!offers || !uids.length) return undefined
  let price: Price | undefined
  for (const uid of uids) {
    const offer = offers[uid]
    if (!offer) continue
    const next = currentOfferPrice(offer, now)
    if (!next) continue
    if (price && (price.rate !== next.rate || price.limited !== next.limited)) return undefined
    if (!price) price = next
    else if (price.base !== next.base || JSON.stringify(price.promotion) !== JSON.stringify(next.promotion)) {
      price = { rate: price.rate, limited: price.limited }
    }
  }
  return price
}

// 模型图表节点报价：支持固定账号优先，多账号合并时若部分旧缓存无报价或跨区优惠不同，优先展示最优可用倍率。
export function resolveChartModelPrice(
  offers: Record<string, Offer> | undefined,
  uids: string[],
  now: number,
  preferredUid?: string,
): Price | undefined {
  if (!offers || !uids.length) return undefined
  if (preferredUid && uids.includes(preferredUid) && offers[preferredUid]) {
    const pinned = currentOfferPrice(offers[preferredUid], now)
    if (pinned) return pinned
  }
  const resolved: Price[] = []
  for (const uid of uids) {
    const offer = offers[uid]
    const next = offer && currentOfferPrice(offer, now)
    if (next) resolved.push(next)
  }
  if (!resolved.length) return undefined
  const first = resolved[0]
  const uniform = resolved.every(item => item.rate === first.rate && item.limited === first.limited)
  if (uniform) {
    const sameMeta = resolved.every(item => item.base === first.base && JSON.stringify(item.promotion) === JSON.stringify(first.promotion))
    return sameMeta ? first : { rate: first.rate, limited: first.limited, ...(first.base !== undefined ? { base: first.base } : {}) }
  }
  const best = [...resolved].sort((a, b) => a.rate !== b.rate ? a.rate - b.rate : Number(b.limited) - Number(a.limited))[0]
  return { ...best, varied: true }
}

export function priceLabel(price: Price): string {
  return price.limited ? "限时免费" : price.rate === 0 ? "免费" : `×${formatRate(price.rate)}`
}

function clockText(minutes: number): string {
  return [Math.floor(minutes / 60), minutes % 60].map(n => String(n).padStart(2, "0")).join(":")
}

export function priceDetailLines(price: Price): string[] {
  const promo = price.promotion
  const lines: string[] = []
  if (promo?.label) lines.push(promo.label)
  lines.push(`${price.varied ? "当前最优" : "当前计费"}：${priceLabel(price)}`)
  if (price.base != null && price.base !== price.rate) {
    lines.push(`原倍率：×${formatRate(price.base)}`)
  }
  if (promo?.daily?.length) {
    lines.push(`优惠时段：北京时间 ${promo.daily.map(w => `${clockText(w.start)}–${clockText(w.end)}`).join(" / ")}`)
  }
  if (promo?.until != null && Number.isFinite(promo.until)) {
    const until = new Date(promo.until + 8 * 3_600_000).toISOString().slice(0, 16).replace("T", " ")
    lines.push(`活动截止：${until}（北京时间）`)
  }
  if (promo?.note) lines.push(promo.note)
  return lines
}
