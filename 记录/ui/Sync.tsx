import { Button, HStack, Image, Menu, ProgressView, Text, VStack, useEffect, useRef, useState, type VirtualNode } from "scripting"
import {
  accountRotationEnabled, accounts, credentialSyncEnabled, fixedAccountUid,
  setAccountRotationEnabled, setCredentialSyncEnabled, setFixedAccountUid, type Account,
} from "../local/store"
import { calendarFeedbackDuration, type CalendarAction, type CalendarNotice } from "./ActionControls"
import { Outline, layout, palette } from "./DashboardTheme"
import { alertError } from "./Shared"

type SyncProgress = { completed: number; total: number; phase: string }

type RenderCalendar = (shortcuts: CalendarAction[], details?: VirtualNode, notice?: CalendarNotice) => VirtualNode
type SyncFeedback = { at: number; error?: string }
type RotationFeedback = { at: number; enabled: boolean }

export function useSyncOperation(onChanged: () => void) {
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<SyncProgress | null>(null)
  const [syncTarget, setSyncTarget] = useState<boolean | null>(null)
  const [syncFeedback, setSyncFeedback] = useState<SyncFeedback | null>(null)
  const lock = useRef(false)
  const cloudSync = credentialSyncEnabled()

  useEffect(() => {
    if (!syncFeedback) return
    const timer = setTimeout(() => {
      try { setSyncFeedback(current => current === syncFeedback ? null : current) }
      catch (error) { console.warn("清除备份反馈失败", error) }
    }, calendarFeedbackDuration)
    return () => clearTimeout(timer)
  }, [syncFeedback])

  async function changeSync() {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setSyncFeedback(null)
    let before: boolean | undefined
    let count: number | undefined
    try {
      before = credentialSyncEnabled()
      count = accounts().length
      setSyncTarget(!before)
      await setCredentialSyncEnabled(!before, (completed, total, phase) => setProgress({ completed, total, phase }))
      setSyncFeedback({ at: Date.now() })
    } catch (error) {
      setSyncFeedback({ at: Date.now(), error: error instanceof Error ? error.message : String(error) })
    }
    finally {
      lock.current = false
      setBusy(false)
      setProgress(null)
      setSyncTarget(null)
      try { if (before !== undefined && (credentialSyncEnabled() !== before || accounts().length !== count)) onChanged() }
      catch (error) { void alertError(error) }
    }
  }

  return { busy, progress, cloudSync, syncTarget, syncFeedback, changeSync, isSyncing: () => lock.current }
}

export function SyncSettings({ items, operation, renderCalendar }: {
  items: Account[]; operation: ReturnType<typeof useSyncOperation>; renderCalendar: RenderCalendar
}) {
  const [rotation, setRotation] = useState(accountRotationEnabled)
  const [fixedUid, setFixedUid] = useState(fixedAccountUid)
  const [rotationFeedback, setRotationFeedback] = useState<RotationFeedback | null>(null)
  const { busy, progress, cloudSync, syncTarget, syncFeedback, changeSync } = operation

  useEffect(() => {
    if (!rotationFeedback) return
    const timer = setTimeout(() => {
      try { setRotationFeedback(current => current === rotationFeedback ? null : current) }
      catch (error) { console.warn("清除轮询反馈失败", error) }
    }, calendarFeedbackDuration)
    return () => clearTimeout(timer)
  }, [rotationFeedback])

  function selectFixed(uid: string) {
    try { setFixedAccountUid(uid); setFixedUid(uid) }
    catch (error) { void alertError(error) }
  }

  function changeRotation() {
    if (operation.isSyncing() || !items.length) return
    const value = !rotation
    try {
      if (!value && !items.some(account => account.uid === fixedUid)) {
        const first = items.find(account => account.enabled !== false) ?? items[0]
        if (!first) return
        setFixedAccountUid(first.uid)
        setFixedUid(first.uid)
      }
      setAccountRotationEnabled(value)
      setRotation(value)
      setRotationFeedback({ at: Date.now(), enabled: value })
    } catch (error) { void alertError(error) }
  }

  return <HomeActions renderCalendar={renderCalendar} items={items} fixedUid={fixedUid} rotation={rotation} cloudSync={cloudSync}
    busy={busy} progress={progress} syncTarget={syncTarget} syncFeedback={syncFeedback} rotationFeedback={rotationFeedback}
    changeSync={changeSync} changeRotation={changeRotation} selectFixed={selectFixed} />
}

export function HomeActions({ renderCalendar, items, fixedUid, rotation, cloudSync, busy = false, progress,
  syncTarget, syncFeedback, rotationFeedback, changeSync, changeRotation, selectFixed }: {
  renderCalendar: RenderCalendar; items: Account[]; fixedUid: string; rotation: boolean; cloudSync: boolean
  busy?: boolean; progress?: SyncProgress | null; syncTarget?: boolean | null; syncFeedback?: SyncFeedback | null; rotationFeedback?: RotationFeedback | null
  changeSync: () => void | Promise<void>; changeRotation: () => void
  selectFixed: (uid: string) => void
}) {
  const fixed = items.find(account => account.uid === fixedUid)
  const fixedName = fixed?.nickname || fixed?.uid
  const hasAccounts = items.length > 0
  const enabledCount = items.filter(account => account.enabled !== false).length
  const rotationActive = rotation && enabledCount > 1
  const rotationStatus = !hasAccounts ? "暂无账号" : !rotation ? `固定账号 · ${fixedName || "未选择"}`
    : enabledCount > 0 ? `已开启 · ${enabledCount} 个已授权` : "已开启 · 暂无已授权账号"
  const syncStatus = cloudSync ? "已开启" : "已关闭"
  const syncActivity = syncTarget == null ? "正在处理 iCloud 备份…" : syncTarget ? "正在开启 iCloud 备份…" : "正在关闭 iCloud 备份…"
  const shortcuts: CalendarAction[] = [
    {
      title: "iCloud 同步", status: busy ? syncActivity : syncStatus, imageAsset: "calendar-sync.png",
      icon: cloudSync ? "checkmark.icloud" : "icloud.slash", tone: cloudSync || busy ? "blue" : "neutral", effect: "pulse",
      hint: busy ? undefined : `同步登录凭据，点击${cloudSync ? "关闭" : "开启"}`, busy, action: changeSync,
    },
    {
      title: "账号轮询", status: rotationStatus, imageAsset: "calendar-rotation.png",
      icon: !hasAccounts ? "person.crop.circle.badge.minus" : rotation ? "arrow.triangle.2.circlepath" : "person.crop.circle",
      tone: rotationActive ? "green" : "neutral", effect: "rotate",
      hint: !hasAccounts ? "添加账号后可配置" : rotation ? "新会话轮流使用可用账号，点击关闭" : "新会话使用固定账号，点击开启",
      disabled: busy || !hasAccounts, action: changeRotation,
    },
  ]
  const showFixed = !rotation && hasAccounts
  const syncError = busy ? undefined : syncFeedback?.error
  const details = (busy || syncError || showFixed) ? <VStack alignment="leading" spacing={6} frame={{ maxWidth: "infinity", alignment: "leading" }}>
    {busy && <VStack alignment="leading" spacing={3} frame={{ maxWidth: "infinity", alignment: "leading" }}>
      <Text font="caption" foregroundStyle={palette.blue}>{syncActivity}</Text>
      {progress && <>
        <ProgressView value={progress.completed} total={progress.total || 1} progressViewStyle="linear" />
        <Text font="caption2" foregroundStyle={palette.muted}>{progress.phase}</Text>
      </>}
    </VStack>}
    {!!syncError && <Text font="caption" foregroundStyle={palette.red}>{`备份操作遇到问题：${syncError}`}</Text>}
    {showFixed && <Menu accessibilityLabel="固定账号" accessibilityValue={fixedName || "未选择"}
      buttonStyle="plain" menuIndicator="hidden" disabled={busy}
      label={<HStack spacing={6} padding={{ horizontal: 10 }} frame={{ maxWidth: "infinity", minHeight: layout.hitTarget }} contentShape="rect"
        background={{ style: palette.surface, shape: { type: "rect", cornerRadius: layout.radius } }} overlay={<Outline />}>
        <Image systemName="person.crop.circle" font="caption" foregroundStyle={palette.blue} accessibilityHidden />
        <Text font="caption" fontWeight="medium" foregroundStyle={palette.ink}>固定账号</Text>
        <Text font="caption" foregroundStyle={palette.blue} lineLimit={1} frame={{ maxWidth: "infinity", alignment: "trailing" }}>{fixedName || "选择账号"}</Text>
        <Image systemName="chevron.down" font="caption2" foregroundStyle={palette.blue} accessibilityHidden />
      </HStack>}>
      {items.map(account => <Button key={account.uid} title={account.nickname || account.uid}
        systemImage={account.uid === fixedUid ? "checkmark" : undefined} action={() => selectFixed(account.uid)} />)}
    </Menu>}
  </VStack> : undefined
  const syncNotice: CalendarNotice | undefined = !busy && syncFeedback ? {
    at: syncFeedback.at, title: "iCloud 备份", icon: syncError ? "exclamationmark.icloud" : shortcuts[0].icon,
    status: syncError ? "操作失败" : syncStatus, tone: syncError ? "orange" : shortcuts[0].tone,
  } : undefined
  const rotationNotice: CalendarNotice | undefined = hasAccounts && rotationFeedback ? {
    at: rotationFeedback.at, title: "账号轮询", icon: "arrow.triangle.2.circlepath",
    status: rotationFeedback.enabled ? rotationStatus : "已关闭，使用固定账号", tone: rotationActive ? "green" : "neutral",
  } : undefined
  const notice = syncNotice && (!rotationNotice || syncNotice.at >= rotationNotice.at) ? syncNotice : rotationNotice
  return renderCalendar(shortcuts, details, notice)
}
