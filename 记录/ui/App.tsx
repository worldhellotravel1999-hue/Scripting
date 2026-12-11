import { NavigationStack, Script, useEffect, useRef, useState } from "scripting"
import { accounts, catalogAccountKey, credentialSyncEnabled, modelCatalogNeedsRefresh, readableSyncedAccounts, reconcileSyncedCredentials, restoreSyncedAccounts, subscribeStore, type Account } from "../local/store"
import { ensureModelCatalog } from "../local/gateway"
import { freshCredential, refreshAccountAvatar } from "../local/upstream"
import { refreshBalance } from "./balanceRefresh"
import { DashboardPage } from "./Dashboard"

// Reopening the account list should reuse the last balance snapshot; only fetch
// accounts that have no recent successful read. Pull-to-refresh always forces a read.
const balanceFreshMs = 5 * 60_000
const balanceNeedsRefresh = (item: Account) => {
  const updatedAt = item.updatedAt
  return typeof updatedAt !== "number" || !Number.isFinite(updatedAt)
    || Date.now() - updatedAt >= balanceFreshMs || item.credits === undefined
}

export function App() {
  const [revision, setRevision] = useState(0)
  const changed = () => setRevision(value => value + 1)

  const active = useRef(true)
  const lock = useRef(false)
  const [refreshing, setRefreshing] = useState(false)

  async function refreshBalances(force = false) {
    if (lock.current) return
    lock.current = true
    let busy = false, added = 0
    try {
      try {
        added = restoreSyncedAccounts()
        const cleanup = reconcileSyncedCredentials()
        if (cleanup.failed) console.warn(`${cleanup.failed} 条旧本机凭据暂未清理`)
      } catch (error) { console.warn("iCloud 账号恢复或凭据清理失败", error) }
      // Renew accounts whose access token is about to lapse; an idle sign-in would otherwise
      // reach the refresh endpoint only after expiry. Balance reads join the same renewal.
      const current = accounts()
      const targets = force ? current : current.filter(balanceNeedsRefresh)
      const renewals = Promise.allSettled(current.map(({ uid }) => freshCredential(uid, 6 * 60 * 60_000)))
      if (targets.length) {
        busy = true
        setRefreshing(true)
        await Promise.allSettled(targets.flatMap(({ uid }) => [refreshBalance(uid), refreshAccountAvatar(uid)]))
      }
      await renewals
      if (active.current && (targets.length || added)) changed()
    } catch (error) {
      console.warn("读取账号余额失败", error)
    } finally {
      lock.current = false
      if (busy && active.current) setRefreshing(false)
    }
  }

  useEffect(() => {
    active.current = true
    let lastCloudCount: number | null = null
    let catalogKey = catalogAccountKey()
    const refreshModels = () => {
      if (modelCatalogNeedsRefresh()) void ensureModelCatalog().catch(() => { /* Keep the last available directory. */ })
    }
    const stopWatchingAccounts = subscribeStore(() => {
      const next = catalogAccountKey()
      if (next === catalogKey) return
      catalogKey = next
      // A linked fetch may already be finishing with the preceding account list.
      void ensureModelCatalog().then(() => { if (active.current) refreshModels() }, () => {})
    })
    void refreshBalances()
    refreshModels()
    const cloudTimer = setInterval(() => {
      if (!credentialSyncEnabled()) return
      try {
        const added = restoreSyncedAccounts()
        const cleanup = reconcileSyncedCredentials()
        const cloudCount = readableSyncedAccounts()
        if (added || cleanup.removed || cloudCount !== null && cloudCount !== lastCloudCount)
          setRevision(value => value + 1)
        lastCloudCount = cloudCount
        if (added) void refreshBalances()
      } catch (error) { console.warn("iCloud 账号恢复失败", error) }
    }, 30_000)
    const removeResume = Script.onResume(() => { setRevision(value => value + 1); void refreshBalances(); refreshModels() })
    return () => { active.current = false; stopWatchingAccounts(); clearInterval(cloudTimer); removeResume() }
  }, [])

  return <NavigationStack>
    <DashboardPage revision={revision} onChanged={changed} refreshing={refreshing} onRefresh={() => refreshBalances(true)} />
  </NavigationStack>
}
