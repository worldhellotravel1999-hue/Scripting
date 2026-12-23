import {
  HStack, Image, ScrollView, Text, VStack,
  useEffect, useMemo, useRef, useState, type VirtualNode,
} from "scripting"
import { accounts, globalAccountEnabled, modelCatalog, records, subscribeStore, usageArchive, type Account } from "../local/store"
import { accountFlowNode, AccountsPanel } from "./Accounts"
import { switchAccountRow } from "./AccountGraph"
import { AccountFlowTopology, accountFlowCloseDurationMs, accountFlowStepCloseDurationMs, type AccountFlowNode } from "./AccountFlowTree"
import { AccountMenuRow, accountPlatforms } from "./AccountMenuRow"
import { accountMatchesProvider, accountProvider, type AccountProvider } from "./accountGraphLayout"
import { useDemoSession } from "./useDemoSession"
import type { DemoReport } from "./demoData"
import { recentAccountUsage, type AccountUsage } from "./accountUsage"
import { foregroundInterval } from "./foregroundInterval"
import { RaccoonLoginControls, useRaccoonLogin } from "./RaccoonLogin"
import { useRaccoonCheckin } from "./RaccoonCheckin"
import { CheckinCard, useCheckinDisplay, useCheckinOperation } from "./Checkin"
import { UsageBands } from "./Data"
import { layout, palette, Surface } from "./DashboardTheme"
import { AddAccountControls, useAccountLogin } from "./LoginPanel"
import { PressButton } from "./ActionControls"
import { ServiceControl, useServiceControl } from "./ReportControls"
import { useSyncOperation, type ModelActions } from "./Sync"
import { ModelStatistics } from "./ModelStatistics"

const readSnapshot = () => ({ items: accounts(), entries: records(), catalog: modelCatalog(), archive: usageArchive(), now: Date.now() })

function useHomeData(revision: number) {
  const [version, setVersion] = useState(0)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const update = () => {
      if (timer !== null) return
      timer = setTimeout(() => {
        timer = null
        try { setVersion(value => value + 1) }
        catch (error) { console.warn("更新首页失败", error) }
      }, 80)
    }
    const unsubscribe = subscribeStore(update)
    const stopClock = foregroundInterval(update, 120_000)
    return () => {
      unsubscribe()
      if (timer !== null) clearTimeout(timer)
      stopClock()
    }
  }, [])
  return useMemo(readSnapshot, [revision, version])
}

export function DashboardPage({ revision, onChanged, refreshing, onRefresh }: {
  revision: number; onChanged: () => void; refreshing: boolean; onRefresh: () => Promise<void>
}) {
  const control = useServiceControl(onChanged)
  const snapshot = useHomeData(revision)
  const { now, archive } = snapshot
  const hasHistory = snapshot.entries.length > 0 || Object.keys(archive.days).length > 0
  const hasRealData = snapshot.items.length > 0 || hasHistory || control.service.running
  const { demo, exitDemo, enterDemo } = useDemoSession(now, hasRealData)
  const { items, entries, catalog } = demo?.report ?? snapshot
  const accountUsage = useMemo(() => recentAccountUsage(entries, now), [entries, now])
  const checkin = useCheckinOperation()
  const codeCheckin = useRaccoonCheckin()
  const sync = useSyncOperation(onChanged)
  const refresh = demo ? undefined : onRefresh
  const [accountsOpen, setAccountsOpen] = useState(false)
  const toggleAccounts = () => setAccountsOpen(!accountsOpen)
  const accountCharts = <AccountCharts key={demo ? "demo" : "live"} demoReport={demo?.report} liveItems={demo ? undefined : snapshot.items} visible={accountsOpen}
    revision={revision} usage={accountUsage} defaultEnabled={!demo && globalAccountEnabled() !== false}
    onChanged={onChanged} busy={refreshing || control.busy || sync.busy}
    modelActions={demo?.modelActions ?? sync} checkin={demo?.checkin ?? checkin} codeCheckin={demo?.codeCheckin ?? codeCheckin} />
  return <DashboardView onRefresh={refresh}
    service={<ServiceControl control={control} demoMode={!!demo} hasRealData={hasRealData} onExitDemo={exitDemo} onEnterDemo={enterDemo}
      accountsLink={<AccountsToggle open={accountsOpen} onToggle={toggleAccounts} />} />}
    accounts={accountCharts} accountsOpen={accountsOpen}
    usage={<UsageBands key={demo ? "demo" : "live"} entries={entries} catalog={catalog} now={now} items={items}
      archive={demo ? undefined : archive} demoMode={!!demo} />} />
}

// Keeps the original top-right entry; tapping toggles the account charts inline on the home page.
export function AccountsToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return <PressButton title="全部账户" value={open ? "已展开" : "已收起"}
    hint={open ? "收起模型图与签到日历" : "在首页展开模型图与签到日历"} feedbackScale={0.94} action={onToggle}>
    <HStack spacing={5} padding={{ horizontal: 8 }} frame={{ minWidth: layout.hitTarget, minHeight: layout.hitTarget }}
      contentShape="rect" foregroundStyle={palette.blue}>
      <Text font="caption2" fontWeight="medium" lineLimit={1}>全部账户</Text>
      <Image systemName="chevron.right" font="caption2" frame={{ width: 10 }} rotationEffect={open ? 90 : 0}
        animation={{ animation: Animation.easeOut(0.24), value: open }} accessibilityHidden />
    </HStack>
  </PressButton>
}

type RefreshAction = { onRefresh?: () => Promise<void> }
const workFreeTitle = "ᵂᵒʳᵏᶠʳᵉᵉ"
const navigationBars: ["navigationBar"] = ["navigationBar"]
const pageStyle = {
  navigationBarTitleDisplayMode: "inline",
  toolbarBackground: { style: palette.surface, bars: navigationBars },
  toolbarBackgroundVisibility: { visibility: "visible", bars: navigationBars },
  navigationContainerBackground: palette.page,
  background: palette.page, tint: palette.ink, foregroundStyle: palette.ink,
} as const

type ManagerProps = {
  revision: number; usage?: AccountUsage; busy: boolean; defaultEnabled: boolean; onChanged: () => void
}

type AccountPanel = { provider: AccountProvider; uid?: string }
const accountFlowAnimation = Animation.spring({ duration: 0.3, bounce: 0.08 })
type FlowProps = ManagerProps & {
  provider: AccountProvider; initialUid?: string; items: Account[]; demo: boolean; closing?: boolean
  onLockChange: (locked: boolean) => void; onClose: () => void
}

// Account login and management grow as one unified topology directly from the center icon.
function AccountManager({ provider, initialUid, items, demo, closing = false, onLockChange, revision, usage, busy, defaultEnabled, onChanged, onClose }:
  FlowProps) {
  const work = useAccountLogin(onChanged), code = useRaccoonLogin(onChanged)
  const [uid, choose] = useState<string | null>(initialUid ?? null)
  const rows = items.filter(item => accountMatchesProvider(item, provider))
  const selected = rows.find(item => item.uid === uid)
  useEffect(() => {
    if (uid !== null && !selected) choose(null)
  }, [uid, selected])
  const locked = work.busy || code.busy
  useEffect(() => { onLockChange(locked) }, [locked])
  const signingIn = work.step !== "idle" || !!work.session || code.open || !!work.pending || !!code.pending
  const authorization = rows.length ? `${rows.filter(item => item.enabled !== false).length}/${rows.length} 已授权`
    : `暂无账号 · 默认${defaultEnabled ? "启用" : "停用"}`
  function authorize() {
    if (!selected || demo || busy || locked || signingIn || closing) return
    if (provider === "workbuddy") work.show({ step: "method", account: selected })
    else code.show(selected)
  }

  const page = signingIn ? "sign-in" : selected ? `account-${selected.uid}` : "accounts"
  const accountNodes: AccountFlowNode[] = [
    ...rows.map(item => accountFlowNode(item, choose, demo, `${provider}-${item.uid}`, locked || closing)),
    { key: "return-flow", title: "返回模型图", hint: "返回模型图", disabled: locked || closing, action: onClose,
      content: <AccountMenuRow icon="back" title="返回模型图" variant="ghost" /> },
  ]
  return <VStack key={`${provider}-${page}`} spacing={0} frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }}>
    {selected && !signingIn ? <AccountsPanel key={selected.uid} selected={selected} demo={demo} revision={revision} usage={usage}
      refreshing={busy} onChanged={onChanged} back={() => choose(null)} authorize={authorize} closing={closing} />
      : demo ? <AccountFlowTopology provider={provider} nodes={accountNodes} closing={closing} />
      : provider === "workbuddy"
        ? <AddAccountControls authorization={authorization} primary={!rows.length} disabled={busy} login={work}
          graph extraNodes={signingIn ? undefined : accountNodes} closing={closing} />
        : <RaccoonLoginControls login={code} count={rows.length} disabled={busy}
          graph extraNodes={signingIn ? undefined : accountNodes} closing={closing} />}
  </VStack>
}

// The model chart, statistics and calendar share the page's live snapshot.
function useAccountPageItems(previewItems?: Account[]) {
  const live = previewItems === undefined
  const [storedItems, setStoredItems] = useState(() => live ? accounts() : [])
  useEffect(() => {
    if (!live) return
    const update = () => {
      const next = accounts()
      setStoredItems(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next)
    }
    update()
    return subscribeStore(update)
  }, [live])
  return previewItems ?? storedItems
}

// The former account page's model chart and calendar are embedded in the home card stack.
export function AccountCharts({ demoReport, liveItems, modelActions, checkin, codeCheckin, initialPanel,
  revision, usage, busy, defaultEnabled, onChanged, visible = true }: {
  demoReport?: DemoReport; liveItems?: Account[]; modelActions: ModelActions; initialPanel?: { provider?: AccountProvider; uid?: string }
  checkin: ReturnType<typeof useCheckinOperation>; codeCheckin: ReturnType<typeof useRaccoonCheckin>; visible?: boolean
} & ManagerProps) {
  const items = useAccountPageItems(demoReport?.items ?? liveItems)
  const display = useCheckinDisplay(items, checkin, codeCheckin)
  const [panel, setPanel] = useState<AccountPanel | null>(() => {
    if (!initialPanel) return null
    const item = items.find(row => row.uid === initialPanel.uid) ?? items[0]
    const provider = initialPanel.provider ?? (item ? accountProvider(item) : "workbuddy")
    if (demoReport && !items.some(row => accountMatchesProvider(row, provider))) return null
    return { provider, uid: initialPanel.uid }
  })
  const [flowClosing, setFlowClosing] = useState(false)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (closeTimer.current !== null) clearTimeout(closeTimer.current)
    }
  }, [])

  const [locked, setLocked] = useState(false)
  const accountCount = (provider: AccountProvider) => items.filter(item => accountMatchesProvider(item, provider)).length
  const isDisabled = (provider: AccountProvider) => locked || (!!demoReport && accountCount(provider) === 0)

  const clearPendingClose = () => {
    if (closeTimer.current !== null) {
      clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }

  const close = () => {
    if (locked || !panel || flowClosing) return
    clearPendingClose()
    setFlowClosing(true)
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null
      if (!mounted.current) return
      switchAccountRow(() => {
        setFlowClosing(false)
        setPanel(null)
      }, accountFlowAnimation)
    }, accountFlowCloseDurationMs)
  }

  const toggle = (provider: AccountProvider) => {
    if (isDisabled(provider)) return
    if (panel?.provider === provider && !flowClosing) {
      close()
      return
    }
    clearPendingClose()
    if (panel && panel.provider !== provider && !flowClosing) {
      setFlowClosing(true)
      closeTimer.current = setTimeout(() => {
        closeTimer.current = null
        if (!mounted.current) return
        switchAccountRow(() => {
          setFlowClosing(false)
          setPanel({ provider })
        }, accountFlowAnimation)
      }, accountFlowStepCloseDurationMs)
      return
    }
    setFlowClosing(false)
    switchAccountRow(() => setPanel({ provider }), accountFlowAnimation)
  }

  const accountControls = { activeProvider: panel?.provider, accountCount, isDisabled, toggleAccount: toggle }
  const flow = panel ? <AccountManager key={`inline-${panel.provider}`} provider={panel.provider} items={items}
    initialUid={panel.uid} demo={!!demoReport} closing={flowClosing} revision={revision} usage={usage} busy={busy}
    defaultEnabled={defaultEnabled} onChanged={onChanged} onLockChange={setLocked} onClose={close} /> : undefined
  const flowLabel = panel ? `${accountPlatforms[panel.provider].name} 账户` : undefined
  return <Surface radius={layout.reportRadius}>
    <VStack alignment="leading" spacing={layout.reportGap} padding={{ horizontal: layout.gutter, top: 12, bottom: 14 }}
      frame={{ maxWidth: "infinity", alignment: "leading" }}>
      <ModelStatistics items={items} actions={modelActions} demoCatalog={demoReport?.catalog} account={accountControls}
        flow={flow} flowClosing={flowClosing} flowLabel={flowLabel} visible={visible} />
      <CheckinCard display={display} demoCalendar={demoReport?.calendar} />
    </VStack>
  </Surface>
}

function ReportTitle({ title, label, fontSize }: { title: string; label: string; fontSize: number }) {
  // Static native typography: keep the title geometry and single VoiceOver header
  // without a perpetual animation on every glyph while the screen is idle.
  return <HStack alignment="firstTextBaseline" spacing={1} foregroundStyle={palette.ink}
    accessibilityElement="ignore" accessibilityLabel={label} accessibilityAddTraits="isHeader">
    {Array.from(title).map((text, index) => (
      <Text key={index} font={fontSize} fontWeight="bold" offset={{ x: 0, y: 1 }}>{text}</Text>
    ))}
  </HStack>
}

export function DashboardView({ service, accounts, accountsOpen = false, usage, onRefresh }: {
  service: VirtualNode; accounts?: VirtualNode; accountsOpen?: boolean; usage: VirtualNode
} & RefreshAction) {
  const [accountsMounted, setAccountsMounted] = useState(false)
  const [accountsShown, setAccountsShown] = useState(false)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    if (accountsOpen) {
      if (accountsMounted) {
        try { setAccountsShown(true) }
        catch (error) { console.warn("恢复显示全部账户失败", error) }
      } else {
        try { setAccountsMounted(true) }
        catch (error) { console.warn("显示全部账户失败", error) }
      }
    } else if (accountsMounted) {
      try { setAccountsShown(false) }
      catch (error) { console.warn("收起全部账户失败", error) }
      timer = setTimeout(() => {
        timer = null
        try { setAccountsMounted(false) }
        catch (error) { console.warn("收起全部账户失败", error) }
      }, 240)
    }
    return () => { if (timer !== null) clearTimeout(timer) }
  }, [accountsOpen, accountsMounted])
  return <ScrollView {...pageStyle} navigationTitle={workFreeTitle}
    toolbar={{ principal: <ReportTitle title={workFreeTitle} label="WorkFree" fontSize={32} /> }}
    scrollDismissesKeyboard="interactively" refreshable={onRefresh}>
    <VStack alignment="leading" spacing={12} frame={{ maxWidth: layout.maxWidth }}
      padding={{ horizontal: layout.pageInset, top: 12, bottom: 28 }}>
      {accountsMounted && accounts ? <>
        <Surface radius={layout.reportRadius}>
          <VStack alignment="leading" spacing={0} padding={{ bottom: 12 }} frame={{ maxWidth: "infinity", alignment: "leading" }}>
            {service}
          </VStack>
        </Surface>
        <VStack key="home-accounts" alignment="leading" spacing={12}
          frame={{ maxWidth: "infinity", alignment: "leading" }}
          opacity={accountsShown ? 1 : 0} offset={{ x: 0, y: accountsShown ? 0 : -10 }}
          scaleEffect={accountsShown ? 1 : 0.985}
          animation={{ animation: accountsShown ? Animation.spring({ duration: 0.42, bounce: 0.06 }) : Animation.easeOut(0.2), value: accountsShown }}
          allowsHitTesting={accountsShown} accessibilityHidden={!accountsShown}>
          {accounts}
        </VStack>
        <Surface radius={layout.reportRadius}>
          <VStack alignment="leading" spacing={0} padding={{ top: 12 }} frame={{ maxWidth: "infinity", alignment: "leading" }}>
            {usage}
          </VStack>
        </Surface>
      </> : <Surface radius={layout.reportRadius}>
        <VStack alignment="leading" spacing={layout.reportGap} frame={{ maxWidth: "infinity", alignment: "leading" }}>
          {service}
          {usage}
        </VStack>
      </Surface>}
    </VStack>
  </ScrollView>
}
