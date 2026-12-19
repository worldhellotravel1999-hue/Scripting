/**
 * 系统翻译扩展的轻量诊断日志。
 *
 * 分享/系统翻译扩展跑在独立进程里，`console` 输出用户看不到，出了问题只能靠
 * 复现猜。这里把关键时间点写进共享 Storage 的小环形缓冲（只留最近 24 条），
 * 主 App 或脚本随时可以读出来看「进程起始 → 预热 → 首个引擎结算」各花了多久。
 *
 * 写入不阻塞首帧：事件先记在内存里，下一次宏任务才合并落盘；
 * 会话结束（core/session 的 finishTranslation）会同步冲刷。
 * 全部读写静默容错：诊断永远不能影响翻译本身。
 */

export type DiagEntry = {
  at: number
  /** 相对进程起始的毫秒数（同一进程内的事件可直接相减）。 */
  t: number
  event: string
  data?: Record<string, unknown>
}

const STORAGE_KEY = "lingo_translation_diag_v1"
const LIMIT = 24
const PROCESS_START = Date.now()

const pending: DiagEntry[] = []
let flushTimer: ReturnType<typeof setTimeout> | undefined

export function processElapsedMs(): number {
  return Date.now() - PROCESS_START
}

function writePending(): void {
  if (!pending.length) return
  const batch = pending.splice(0, pending.length)
  try {
    const stored = Storage.get<DiagEntry[]>(STORAGE_KEY, { shared: true })
    const entries = Array.isArray(stored) ? stored.slice(-(LIMIT - 1)) : []
    Storage.set(STORAGE_KEY, entries.concat(batch).slice(-LIMIT), { shared: true })
  } catch {}
}

/** 把排队中的诊断同步落盘（会话结束时调用）。 */
export function flushDiag(): void {
  if (flushTimer !== undefined) {
    try { clearTimeout(flushTimer) } catch {}
    flushTimer = undefined
  }
  writePending()
}

export function recordDiag(event: string, data?: Record<string, unknown>): void {
  try {
    pending.push({ at: Date.now(), t: processElapsedMs(), event, data })
    if (flushTimer !== undefined) return
    // 定时器回调里的同步异常会终止整个脚本，这里必须兜底。
    const run = () => {
      flushTimer = undefined
      writePending()
    }
    try {
      flushTimer = setTimeout(() => { try { run() } catch {} }, 0)
    } catch {
      run()
    }
  } catch {}
}

export function readDiag(): DiagEntry[] {
  flushDiag()
  try {
    const stored = Storage.get<DiagEntry[]>(STORAGE_KEY, { shared: true })
    return Array.isArray(stored) ? stored : []
  } catch {
    return []
  }
}

/** 一条可读摘要（诊断面板/日志用）。 */
export function formatDiag(entry: DiagEntry): string {
  const data = entry.data && Object.keys(entry.data).length
    ? ` ${JSON.stringify(entry.data)}`
    : ""
  return `+${entry.t}ms ${entry.event}${data}`
}
