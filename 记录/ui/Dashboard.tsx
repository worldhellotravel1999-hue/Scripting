import { HStack, Image, NavigationLink, ScrollView, ScrollViewReader, Text, VStack, useEffect, useMemo, useState, type VirtualNode } from "scripting"
import { accounts, globalAccountEnabled, modelCatalog, records, subscribeStore, usageArchive, type Account } from "../local/store"
import { AccountsPanel } from "./Accounts"
import { CheckinCard, useCheckinOperation } from "./Checkin"
import { UsageBands } from "./Data"
import { layout, palette, Surface } from "./DashboardTheme"
import { AddAccountControls, useAccountLogin } from "./LoginPanel"
import { ServiceControl, useServiceControl } from "./ReportControls"
import { SyncSettings, useSyncOperation } from "./Sync"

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
    const clock = setInterval(update, 30_000)
    return () => {
      unsubscribe()
      if (timer !== null) clearTimeout(timer)
      clearInterval(clock)
    }
  }, [])
  return useMemo(readSnapshot, [revision, version])
}

export function DashboardPage({ revision, onChanged, refreshing, onRefresh }: {
  revision: number; onChanged: () => void; refreshing: boolean; onRefresh: () => Promise<void>
}) {
  const control = useServiceControl(onChanged)
  const { items, entries, catalog, archive, now } = useHomeData(revision)
  const checkin = useCheckinOperation()
  const sync = useSyncOperation(onChanged)
  const accountsPage = <AccountsPage items={items} defaultEnabled={globalAccountEnabled() !== false}
    onChanged={onChanged} onRefresh={onRefresh} busy={control.busy || sync.busy}
    renderAccountList={authorize => <AccountsPanel revision={revision} onChanged={onChanged} refreshing={refreshing} authorize={authorize} />}
    accountExtras={<SyncSettings items={items} operation={sync}
      renderCalendar={(shortcuts, details, notice) => <CheckinCard items={items} operation={checkin}
        shortcuts={shortcuts} details={details} notice={notice} />} />} />
  return <DashboardView onRefresh={onRefresh} service={<ServiceControl control={control} accountsLink={<AccountsLink destination={accountsPage} />} />}
    usage={<UsageBands entries={entries} catalog={catalog} now={now} items={items} archive={archive} />} />
}

export function AccountsLink({ destination }: { destination: VirtualNode }) {
  return <NavigationLink destination={destination} buttonStyle="plain" accessibilityLabel="全部账户">
    <HStack spacing={5} padding={{ horizontal: 8 }} frame={{ minWidth: layout.hitTarget, minHeight: layout.hitTarget }}
      contentShape="rect" foregroundStyle={palette.blue}>
      <Text font="caption2" fontWeight="medium" lineLimit={1}>全部账户</Text>
      <Image systemName="chevron.right" font="caption2" frame={{ width: 10 }} accessibilityHidden />
    </HStack>
  </NavigationLink>
}

type RefreshAction = { onRefresh?: () => Promise<void> }
const workFreeTitle = "ᵂᵒʳᵏᶠʳᵉᵉ"
const accountTitle = "𝙰𝚌𝚌𝚘𝚞𝚗𝚝"
const navigationBars: ["navigationBar"] = ["navigationBar"]
const pageStyle = {
  navigationBarTitleDisplayMode: "inline",
  toolbarBackground: { style: palette.surface, bars: navigationBars },
  toolbarBackgroundVisibility: { visibility: "visible", bars: navigationBars },
  navigationContainerBackground: palette.page,
  background: palette.page, tint: palette.ink, foregroundStyle: palette.ink,
} as const

const accountLoginAnchor = "account-login"

export function AccountsPage({ items, defaultEnabled, onChanged, onRefresh, busy, renderAccountList, accountExtras }: {
  items: Account[]; defaultEnabled: boolean; onChanged: () => void; busy?: boolean
  renderAccountList?: (authorize: (account: Account) => void) => VirtualNode; accountExtras: VirtualNode
} & RefreshAction) {
  const count = items.length
  const enabled = items.filter(item => item.enabled !== false).length
  const authorization = count ? `${enabled}/${count} 已授权` : `暂无账号 · 默认${defaultEnabled ? "启用" : "停用"}`
  const login = useAccountLogin(onChanged)
  return <ScrollViewReader>{proxy => (
    <ScrollView {...pageStyle} navigationTitle={accountTitle}
      toolbar={{ principal: <AnimatedTitle title={accountTitle} label="Account" fontSize={24} /> }}
      refreshable={onRefresh}>
      <VStack alignment="leading" spacing={12} frame={{ maxWidth: layout.maxWidth }} padding={{ horizontal: layout.pageInset, top: 12, bottom: 28 }}>
        <Surface radius={layout.reportRadius}>
          <VStack key={accountLoginAnchor} alignment="leading" spacing={10} padding={{ horizontal: layout.gutter, vertical: 14 }}>
            <AddAccountControls authorization={authorization} primary={!count} disabled={busy} login={login} />
            {accountExtras}
          </VStack>
        </Surface>
        {renderAccountList && <Surface radius={layout.reportRadius}>
          <VStack alignment="leading" spacing={4} padding={{ horizontal: layout.gutter, top: 14, bottom: 6 }}>
            <Text font="caption" fontWeight="semibold" foregroundStyle={palette.ink} accessibilityAddTraits="isHeader">账号列表</Text>
            {renderAccountList(account => {
              login.show({ step: "method", account })
              void withAnimation(Animation.easeOut(0.25), () => proxy.scrollTo(accountLoginAnchor, "top"))
            })}
          </VStack>
        </Surface>}
      </VStack>
    </ScrollView>
  )}</ScrollViewReader>
}

function AnimatedTitle({ title, label, fontSize }: { title: string; label: string; fontSize: number }) {
  const [rising, setRising] = useState(false)
  const letters = useMemo(() => Array.from(title, (text, index) => ({
    text,
    wave: Animation.smooth({ duration: 0.8 }).repeatForever(true).delay(index * 0.13),
  })), [title])

  return <HStack alignment="firstTextBaseline" spacing={1} foregroundStyle={palette.blue}
    accessibilityElement="ignore" accessibilityLabel={label} accessibilityAddTraits="isHeader"
    onAppear={() => setRising(true)} onDisappear={() => setRising(false)}>
    {letters.map(({ text, wave }, index) => (
      <Text key={index} font={fontSize} fontWeight="bold" offset={{ x: 0, y: rising ? 1 : 6 }}
        animation={{ animation: wave, value: rising }}>{text}</Text>
    ))}
  </HStack>
}

export function DashboardView({ service, usage, onRefresh }: {
  service: VirtualNode; usage: VirtualNode
} & RefreshAction) {
  return <ScrollView {...pageStyle} navigationTitle={workFreeTitle}
    toolbar={{ principal: <AnimatedTitle title={workFreeTitle} label="WorkFree" fontSize={32} /> }}
    scrollDismissesKeyboard="interactively" refreshable={onRefresh}>
    <VStack alignment="leading" spacing={12} frame={{ maxWidth: layout.maxWidth }}
      padding={{ horizontal: layout.pageInset, top: 12, bottom: 28 }}>
      {service}{usage}
    </VStack>
  </ScrollView>
}

