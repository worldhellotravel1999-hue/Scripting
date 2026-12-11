import type { Account } from "./store"

// 演示数据只存在当前脚本实例内，用于无真实账号时预览 Dashboard 的完整 UI。
const now = Date.now()

const initialAccounts: Account[] = [
  { uid: "demo-cn-01", nickname: "林墨 · 国内", site: "cn", enterpriseId: "", enabled: true, credits: 8420, total: 12000, updatedAt: now - 18 * 60_000 },
  { uid: "demo-cn-02", nickname: "Nova Studio", site: "cn", enterpriseId: "", enabled: true, credits: 3210, total: 10000, error: "上次余额同步超时，当前显示最近快照", updatedAt: now - 2 * 3_600_000 },
  { uid: "demo-global-01", nickname: "Atlas Lab", site: "intl", enterpriseId: "", enabled: false, credits: -1, total: -1, updatedAt: now - 5 * 3_600_000 },
]

const listeners = new Set<() => void>()
let demoAccountsState = initialAccounts.map(item => ({ ...item }))

function notify() { for (const listener of [...listeners]) listener() }
export function subscribeDemo(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function isDemoAccount(uid: string): boolean { return uid.startsWith("demo-") }
export function demoAccounts(): Account[] { return demoAccountsState.map(item => ({ ...item })) }
export function demoSetAccountHttpEnabled(uid: string, enabled: boolean) {
  demoAccountsState = demoAccountsState.map(item => item.uid === uid ? { ...item, enabled } : item)
  notify()
}

export function demoReorderAccounts(uid: string, direction: -1 | 1) {
  const from = demoAccountsState.findIndex(item => item.uid === uid)
  const to = from + direction
  if (from < 0 || to < 0 || to >= demoAccountsState.length) return
  const next = [...demoAccountsState]
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item)
  demoAccountsState = next
  notify()
}

export async function demoRefreshBalance(uid: string) {
  await new Promise<void>(resolve => setTimeout(resolve, 280))
  demoAccountsState = demoAccountsState.map(item => item.uid === uid ? {
    ...item, credits: item.credits != null && item.credits >= 0 ? item.credits + 18 : item.credits,
    error: undefined, updatedAt: Date.now(),
  } : item)
  notify()
}

