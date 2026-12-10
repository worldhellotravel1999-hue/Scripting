/**
 * 系统翻译扩展的跨进程译文缓存。
 *
 * 系统 Translation UI 每次从选中文字启动都是新的 JS 进程，core/translate.ts
 * 里的 30 分钟内存缓存留不住；同一段文字反复翻译时又会从模型冷启动。
 * 这里把纯系统引擎的成功译文按「原文哈希 + 源/目标语言」写入共享 Storage，
 * 新进程命中后直接显示，不再发起原生请求。只服务 engineMode="system"，
 * 不改变主界面 / App Store / GitHub / 截图管线的缓存语义。
 *
 * 全部读写静默容错，缓存失败不影响翻译本身。
 */

type SystemCacheEntry = {
  at: number
  /** 原文：命中时逐字比对，防止哈希碰撞或内容变化后误用旧译文。 */
  text: string
  source: string
  target: string
  value: string
}

const STORAGE_KEY = "lingo_system_translation_cache_v1"
const TTL_MS = 7 * 24 * 60 * 60 * 1000
const LIMIT = 48
/** 单条译文上限；超长文本不落盘，避免 Storage 膨胀。 */
const ENTRY_LIMIT_BYTES = 48 * 1024
const STORE_LIMIT_BYTES = 512 * 1024

/** FNV-1a：原文可达数千字，不能直接当 Storage 键。 */
function hash(value: string) {
  let result = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    result ^= value.charCodeAt(index)
    result = Math.imul(result, 16777619)
  }
  return (result >>> 0).toString(36)
}

function cacheKey(text: string, source: string, target: string) {
  return `${hash(text)}:${source}:${target}`
}

function readStore(): Record<string, SystemCacheEntry> {
  try {
    const value = Storage.get<Record<string, SystemCacheEntry>>(STORAGE_KEY, { shared: true })
    return value && typeof value === "object" ? value : {}
  } catch {
    return {}
  }
}

function prune(store: Record<string, SystemCacheEntry>) {
  const keys = Object.keys(store).sort((a, b) => (store[b]?.at || 0) - (store[a]?.at || 0))
  for (const key of keys.slice(LIMIT)) delete store[key]
  if (JSON.stringify(store).length <= STORE_LIMIT_BYTES) return
  // 超限时丢掉最早的一半，热门条目仍能命中。
  const remaining = Object.keys(store).sort((a, b) => (store[b]?.at || 0) - (store[a]?.at || 0))
  for (const stale of remaining.slice(Math.max(1, Math.floor(remaining.length / 2)))) {
    delete store[stale]
  }
}

/** 读取已完成的系统译文；原文不一致、过期或为空时返回 null。 */
export function readSystemTranslationCache(
  text: string,
  source: string,
  target: string,
): string | null {
  try {
    const entry = readStore()[cacheKey(text, source, target)]
    if (!entry || entry.text !== text || entry.source !== source || entry.target !== target) return null
    if (!Number.isFinite(entry.at) || Date.now() - entry.at > TTL_MS) return null
    const value = String(entry.value || "").trim()
    return value || null
  } catch {
    return null
  }
}

/** 写入成功的系统译文；原文与译文相同（无需翻译）不落盘。 */
export function writeSystemTranslationCache(
  text: string,
  source: string,
  target: string,
  value: string,
) {
  const sourceText = String(text || "").trim()
  const translated = String(value || "").trim()
  if (!sourceText || !translated || translated === sourceText) return
  try {
    const store = readStore()
    const entry: SystemCacheEntry = {
      at: Date.now(),
      text: sourceText,
      source,
      target,
      value: translated,
    }
    if (JSON.stringify(entry).length > ENTRY_LIMIT_BYTES) return
    store[cacheKey(sourceText, source, target)] = entry
    prune(store)
    Storage.set(STORAGE_KEY, store, { shared: true })
  } catch {}
}
