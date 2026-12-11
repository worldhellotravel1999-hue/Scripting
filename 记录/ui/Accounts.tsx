import {
  Button, Circle, fetch, GeometryReader, HStack, Image, LazyVStack, RoundedRectangle, Spacer, Text,
  VStack, ZStack, useEffect, useRef, useState,
} from "scripting"
import { accounts, removeAccount, reorderAccounts, subscribeStore, type Account } from "../local/store"
import { demoAccounts, demoReorderAccounts, isDemoAccount, subscribeDemo } from "../local/demo"
import { ActionButton, PressButton } from "./ActionControls"
import { Hairline, layout, palette } from "./DashboardTheme"

const sites = {
  cn: { label: "国内", ink: palette.green, fill: palette.heat2 },
  intl: { label: "国际", ink: palette.blue, fill: palette.blueWash },
  workbuddy: { label: "旧国际", ink: palette.orange, fill: palette.orangeWash },
}
const states = {
  normal: { label: "正常", ink: palette.green, fill: palette.heat1 },
  error: { label: "异常", ink: palette.red, fill: palette.redWash },
  unknown: { label: "待检测", ink: palette.orange, fill: palette.orangeWash },
}
const creditHeat = [palette.heat1, palette.heat2, palette.heat3, palette.heat4, palette.heat5]
const accountName = (item: Account) => item.nickname.trim() || item.uid
const emailOf = (item: Account & { email?: string }) => typeof item.email === "string" ? item.email.trim() : ""
const hasNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value)
const statusOf = (item: Account) => item.error ? "error" : hasNumber(item.credits) ? "normal" : "unknown"
const creditsText = (value?: number) => !hasNumber(value) ? "" : value < 0 ? "不限量" : value.toLocaleString("zh-CN")
const shortDate = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
const animate = (change: () => void) => { void withAnimation(Animation.easeOut(0.24), change) }
// Keep decoded avatars while the account page is closed; reopening the list should
// not blank every portrait and download it again.
type AvatarCacheEntry = { url: string; image: UIImage; checkedAt: number }
const avatarCache = new Map<string, AvatarCacheEntry>()

function StatusPill({ state }: { state: keyof typeof states }) {
  const { label, ink, fill } = states[state]
  return <HStack spacing={3} padding={{ horizontal: 5, vertical: 2 }}
    background={{ style: fill, shape: { type: "rect", cornerRadius: layout.smallRadius } }}
    fixedSize={{ horizontal: true, vertical: false }} animation={{ animation: Animation.easeOut(0.18), value: state }}>
    <Circle fill={ink} frame={{ width: 4, height: 4 }} accessibilityHidden />
    <Text font="caption2" fontWeight="medium" foregroundStyle={ink} lineLimit={1}>{label}</Text>
  </HStack>
}

function CreditLine({ remaining = false, text, fraction }: { remaining?: boolean; text: string; fraction?: number }) {
  return <HStack spacing={8}>
    <Text font="caption" foregroundStyle={palette.muted} frame={{ minWidth: 52, alignment: "leading" }}>{remaining ? "剩余积分" : "总额度"}</Text>
    {fraction === undefined ? <Spacer minLength={0} /> : <GeometryReader frame={{ height: 22 }} accessibilityHidden>{({ size }) => (
      <ZStack alignment="leading" frame={{ width: size.width, height: size.height }}>
        <RoundedRectangle cornerRadius={4} fill={palette.well} frame={{ height: 7 }} />
        {fraction > 0 && <RoundedRectangle cornerRadius={4} fill={remaining ? palette.heat4 : palette.rankBar}
          frame={{ width: size.width * fraction, height: 7 }} />}
      </ZStack>
    )}</GeometryReader>}
    <Text font={remaining ? "subheadline" : "caption"} fontWeight={remaining ? "semibold" : "medium"} monospacedDigit
      foregroundStyle={remaining && text !== "—" ? palette.green : palette.muted} lineLimit={1} minScaleFactor={0.75}
      padding={{ horizontal: 5, vertical: 2 }}
      background={remaining && text !== "—" ? { style: palette.greenWash, shape: { type: "rect", cornerRadius: 4 } } : undefined}
      frame={{ minWidth: 76, maxWidth: 100, alignment: "trailing" }}>{text}</Text>
  </HStack>
}

function AccountAvatar({ item }: { item: Account }) {
  const url = item.avatarUrl
  const checkedAt = item.avatarCheckedAt ?? 0
  const seed = url ? avatarCache.get(item.uid) : undefined
  const [loaded, setLoaded] = useState<{ url: string; image: UIImage } | undefined>(() =>
    seed && seed.url === url && seed.checkedAt >= checkedAt ? { url: seed.url, image: seed.image } : undefined)
  useEffect(() => {
    if (!url) { setLoaded(undefined); return }
    const cached = avatarCache.get(item.uid)
    if (cached && cached.url === url && cached.checkedAt >= checkedAt) {
      setLoaded(current => current?.url === url && current.image === cached.image
        ? current
        : { url, image: cached.image })
      return
    }
    let active = true
    async function loadAvatar(avatarUrl: string) {
      try {
        const response = await fetch(avatarUrl, { timeout: 8, headers: { "Cache-Control": "no-cache" } })
        if (!active || !response.ok || Number(response.headers.get("content-length")) > 2_000_000) return
        const data = await response.data()
        const image = data.size <= 2_000_000 ? UIImage.fromData(data) : null
        if (active && image) {
          avatarCache.set(item.uid, { url: avatarUrl, image, checkedAt })
          setLoaded({ url: avatarUrl, image })
        }
      } catch { /* Leave the last image or the system icon visible. */ }
    }
    void loadAvatar(url)
    return () => { active = false }
  }, [url, item.uid, item.avatarCheckedAt])

  const site = sites[item.site]
  const size = { width: 34, height: 34 }
  const shape = { type: "rect", cornerRadius: layout.radius } as const
  const fallback = <Image systemName={item.enterpriseId ? "building.2" : "person.crop.circle"}
    font="body" foregroundStyle={site.ink} frame={size} accessibilityHidden background={{ style: site.fill, shape }} />
  if (!loaded || loaded.url !== url) return fallback
  return <Image image={loaded.image} renderingMode="original" resizable scaleToFill
    frame={size} clipShape={shape} accessibilityHidden />
}

type RowProps = {
  item: Account; expanded: boolean; busy: boolean
  onToggle: () => void
}
function AccountRow({ item, expanded, busy, onToggle }: RowProps) {
  const name = accountName(item), email = emailOf(item), state = statusOf(item)
  const balance = creditsText(item.credits), quota = creditsText(item.total)
  const { credits, total } = item
  let totalFraction: number | undefined, balanceFraction: number | undefined
  if (hasNumber(total) && total > 0 && hasNumber(credits) && credits >= 0) {
    const scale = Math.max(total, credits)
    totalFraction = total / scale
    balanceFraction = credits / scale
  }
  const site = sites[item.site]
  const accountType = `${site.label}${item.enterpriseId ? "企业" : "个人"}`
  const filledCells = Math.ceil((balanceFraction ?? 0) * creditHeat.length)
  const updated = hasNumber(item.updatedAt) && Number.isFinite(new Date(item.updatedAt).getTime()) ? shortDate.format(item.updatedAt) : ""
  const updateLabel = busy ? "正在刷新余额…" : updated ? `更新于 ${updated}` : "暂无更新时间"
  const summary = `${name}，${states[state].label}，${accountType}，UID ${item.uid}，剩余积分 ${balance || "暂无数据"}，总额度 ${quota || "暂无数据"}，${updateLabel}`
  return <VStack alignment="leading" spacing={0} frame={{ maxWidth: "infinity", alignment: "leading" }}>
    <PressButton title={summary} value={expanded ? "已展开" : "已折叠"} hint={expanded ? "收起账号详情" : "展开账号详情"} action={onToggle}>
      <HStack spacing={9} padding={{ horizontal: 6, vertical: 9 }}
        frame={{ maxWidth: "infinity", minHeight: layout.hitTarget, alignment: "leading" }} contentShape="rect">
        <AccountAvatar item={item} />
        <VStack alignment="leading" spacing={4} frame={{ maxWidth: "infinity", alignment: "leading" }}>
          <Text font="subheadline" fontWeight="semibold" foregroundStyle={palette.ink}
            lineLimit={2} fixedSize={{ horizontal: false, vertical: true }}>{name}</Text>
          <HStack spacing={5}>
            <Text font="caption2" foregroundStyle={palette.muted} lineLimit={1} minScaleFactor={0.8}>{accountType}</Text>
            <StatusPill state={state} />
          </HStack>
        </VStack>
        <VStack alignment="trailing" spacing={4} frame={{ minWidth: 64, maxWidth: 106, alignment: "trailing" }}>
          <Text font="subheadline" fontWeight="semibold" monospacedDigit lineLimit={1} minScaleFactor={0.7}
            foregroundStyle={balance ? palette.green : palette.muted}>{balance || "—"}</Text>
          <HStack spacing={4}>
            <Text font="caption2" foregroundStyle={palette.muted} lineLimit={1} minScaleFactor={0.8}>{busy ? "刷新中…" : "剩余积分"}</Text>
            {balanceFraction !== undefined && <HStack spacing={1} accessibilityHidden>
              {creditHeat.map((color, index) => <RoundedRectangle key={index} cornerRadius={1.5} frame={{ width: 5, height: 7 }}
                fill={index < filledCells ? color : palette.well} />)}
            </HStack>}
          </HStack>
        </VStack>
        <Image systemName={expanded ? "chevron.up" : "chevron.down"} font="caption2" foregroundStyle={palette.muted} accessibilityHidden />
      </HStack>
    </PressButton>
    {expanded && <VStack alignment="leading" spacing={7} padding={10}
      background={{ style: palette.band, shape: { type: "rect", cornerRadius: layout.radius } }}
      transition={Transition.opacity()}>
      <CreditLine text={quota || "—"} fraction={totalFraction} />
      <CreditLine remaining text={balance || "—"} fraction={balanceFraction} />
      <Hairline />
      <Text font="caption" foregroundStyle={palette.muted} textSelection>{`UID ${item.uid}`}</Text>
      {!!email && <Text font="caption" foregroundStyle={palette.muted} textSelection>{email}</Text>}
      <Text font="caption" foregroundStyle={busy ? palette.blue : palette.muted}>{updateLabel}</Text>
      {!!item.error && <Text font="footnote" foregroundStyle={palette.orange} textSelection>{item.error}</Text>}
    </VStack>}
  </VStack>
}

type ListProps = {
  items: Account[]; refreshingAll: boolean; demo?: boolean
  authorize: (item: Account) => void
  requestRemove: (item: Account) => void; move: (uid: string, direction: -1 | 1) => void
}
export function AccountList({ items, refreshingAll, authorize, requestRemove, move, demo = false }: ListProps) {
  const [expandedUid, setExpandedUid] = useState<string | null>(null)
  const toggleExpanded = (uid: string) => {
    setExpandedUid(expandedUid === uid ? null : uid)
  }
  if (!items.length) return null
  return <LazyVStack alignment="leading" spacing={0} swipeActionsContainer>
    {items.map((item, index) => <VStack key={item.uid} alignment="leading" spacing={0}>
      {index > 0 && <Hairline />}
      <VStack alignment="leading" spacing={0}
        leadingSwipeActions={{ allowsFullSwipe: false, actions: [
          <Button title="上移" systemImage="arrow.up" tint={palette.blueWash} foregroundStyle={palette.blue} disabled={refreshingAll || index === 0}
            action={() => { if (index > 0) move(item.uid, -1) }} />,
          ...(!demo ? [<Button title="重新授权" systemImage="key.fill" tint={palette.orangeWash} foregroundStyle={palette.orange} disabled={refreshingAll}
            action={() => authorize(item)} />] : []),
        ] }}
        trailingSwipeActions={{ allowsFullSwipe: false, actions: [
          <Button title="下移" systemImage="arrow.down" tint={palette.blueWash} foregroundStyle={palette.blue} disabled={refreshingAll || index >= items.length - 1}
            action={() => { if (index < items.length - 1) move(item.uid, 1) }} />,
          ...(!demo ? [<Button title="删除" systemImage="trash" role="destructive" tint={palette.redWash} foregroundStyle={palette.red} disabled={refreshingAll}
            action={() => requestRemove(item)} />] : []),
        ] }}>
        <AccountRow item={item} expanded={!demo && expandedUid === item.uid} busy={refreshingAll}
          onToggle={() => animate(() => toggleExpanded(item.uid))} />
      </VStack>
    </VStack>)}
  </LazyVStack>
}

export function AccountsPanel({ revision, onChanged, refreshing = false, authorize }: {
  revision: number; onChanged: () => void; refreshing?: boolean; authorize: (item: Account) => void
}) {
  const [demoMode, setDemoMode] = useState(false)
  const currentDemoMode = useRef(demoMode)
  currentDemoMode.current = demoMode
  const [items, setItems] = useState(() => accounts())
  const [feedback, setFeedback] = useState("")
  const reload = () => {
    const realItems = accounts()
    if (realItems.length && currentDemoMode.current) {
      currentDemoMode.current = false
      setDemoMode(false)
    }
    const next = currentDemoMode.current ? demoAccounts() : realItems
    // Opening the page runs both the mount effect and onAppear. Reuse the current
    // array when nothing changed so the list does not rebuild for no reason.
    setItems(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next)
  }
  const changed = () => { reload(); onChanged() }
  const failed = (error: unknown) => setFeedback(error instanceof Error ? error.message : String(error))
  useEffect(() => { reload() }, [revision, demoMode])
  useEffect(() => {
    const unsubscribeStore = typeof subscribeStore === "function" ? subscribeStore(reload) : () => {}
    const unsubscribeDemo = subscribeDemo(reload)
    return () => { unsubscribeStore(); unsubscribeDemo() }
  }, [demoMode])
  function update(uid: string, action: () => void) {
    setFeedback("")
    try { action() } catch (error) { failed(error) } finally { changed() }
  }
  function move(uid: string, direction: -1 | 1) {
    update(uid, () => {
      if (isDemoAccount(uid)) { demoReorderAccounts(uid, direction); return }
      const order = accounts().map(item => item.uid)
      const from = order.indexOf(uid), to = from + direction
      if (from < 0 || to < 0 || to >= order.length) return
      order.splice(from, 1); order.splice(to, 0, uid); reorderAccounts(order)
    })
  }
  return <VStack alignment="leading" spacing={10} frame={{ maxWidth: "infinity", alignment: "leading" }} onAppear={reload}>
    {demoMode && <Text font="caption" foregroundStyle={palette.blue}>演示账号</Text>}
    {(demoMode || !items.length) && <ActionButton title={demoMode ? "退出演示" : "查看演示"} icon={demoMode ? "xmark" : "play"} kind="quiet"
      action={() => {
        if (demoMode) { currentDemoMode.current = false; setDemoMode(false); setItems(accounts()); return }
        if (!accounts().length) { currentDemoMode.current = true; setDemoMode(true); setItems(demoAccounts()) }
      }} />}
    {!!feedback && <HStack alignment="top" spacing={7} padding={{ horizontal: 3, top: 3 }}>
      <Image systemName="exclamationmark.circle" font="footnote" foregroundStyle={palette.red} accessibilityHidden />
      <Text font="footnote" foregroundStyle={palette.red} lineLimit={2} fixedSize={{ horizontal: false, vertical: true }} textSelection>{feedback}</Text>
    </HStack>}
    <AccountList items={items} refreshingAll={refreshing && !demoMode}
      authorize={authorize} move={move}
      requestRemove={item => { if (!isDemoAccount(item.uid)) update(item.uid, () => removeAccount(item.uid)) }} demo={demoMode} />
  </VStack>
}
