import {
  Circle, fetch, GeometryReader, HStack, Image, ProgressView, RoundedRectangle, Text, VStack, ZStack, useEffect, useRef, useState, type Shape, type VirtualNode,
} from "scripting"
import { accountCredentialVersion, accounts, removeAccount, type Account } from "../local/store"
import { isDemoAccount } from "../local/demo"
import { Hairline, nativeGlass, palette } from "./DashboardTheme"
import type { AccountFlowNode } from "./AccountFlowTree"
import { AccountGraphCard, rowMessage, switchAccountRow, type GraphChoice } from "./AccountGraph"
import { AccountMenuRow, accountIconSize, accountPlatforms } from "./AccountMenuRow"
import { accountProvider } from "./accountGraphLayout"
import { AccountUsageDetails } from "./AccountUsageDetails"
import { AccountConfirmation, useAccountConfirmation } from "./AccountConfirmation"
import type { AccountUsage } from "./accountUsage"

const sites = {
  cn: { label: "国内", ink: palette.green, fill: palette.heat2 },
  intl: { label: "国际", ink: palette.blue, fill: palette.blueWash },
  workbuddy: { label: "旧国际", ink: palette.orange, fill: palette.orangeWash },
  raccoon: { label: "官网", ink: palette.green, fill: palette.greenWash },
}
const states = { normal: "正常", error: "异常", unknown: "待检测" }
const accountName = (item: Account) => item.nickname.trim() || item.uid
const emailOf = (item: Account & { email?: string }) => typeof item.email === "string" ? item.email.trim() : ""
const hasNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value)
const statusOf = (item: Account) => item.error ? "error" : hasNumber(item.credits) ? "normal" : "unknown"
const creditsText = (value?: number) => !hasNumber(value) ? "" : value < 0 ? "不限量" : value.toLocaleString("zh-CN")
const shortDate = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
// Keep decoded avatars while the account page is closed; reopening the list should
// not blank every portrait and download it again.
type AvatarCacheEntry = { url: string; image: UIImage; checkedAt: number }
const avatarCache = new Map<string, AvatarCacheEntry>()
const avatarInFlight = new Map<string, Promise<UIImage | null>>()

export function AccountAvatar({ item, diameter = 24, cornerRadius }: { item: Account; diameter?: number; cornerRadius?: number }) {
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
        let task = avatarInFlight.get(avatarUrl)
        if (!task) {
          task = (async () => {
            const response = await fetch(avatarUrl, { timeout: 8 })
            if (!response.ok || Number(response.headers.get("content-length")) > 2_000_000) return null
            const data = await response.data()
            return data.size <= 2_000_000 ? UIImage.fromData(data) : null
          })().catch(() => null).finally(() => { avatarInFlight.delete(avatarUrl) })
          avatarInFlight.set(avatarUrl, task)
        }
        const image = await task
        if (active && image) {
          avatarCache.set(item.uid, { url: avatarUrl, image, checkedAt })
          setLoaded({ url: avatarUrl, image })
        }
      } catch { /* Keep the previous portrait or the initials. */ }
    }
    void loadAvatar(url)
    return () => { active = false }
  }, [url, item.uid, item.avatarCheckedAt])

  const size = { width: diameter, height: diameter }
  const shape: Shape = cornerRadius === undefined ? "circle" : { type: "rect", cornerRadius }
  if (loaded && loaded.url === url) return <Image image={loaded.image} renderingMode="original" resizable scaleToFill
    frame={size} clipShape={shape} accessibilityHidden />
  const { ink, fill } = sites[item.site]
  const name = item.nickname.trim()
  const initials = name && !/^\d+$/.test(name) ? Array.from(name)[0].toUpperCase() : item.uid.slice(-2)
  return <Text font={diameter / 2} fontWeight="semibold" lineLimit={1} minScaleFactor={0.7} foregroundStyle={ink}
    frame={size} background={{ style: fill, shape }} accessibilityHidden>{initials}</Text>
}

function menuAvatar(item: Account) {
  if (!item.avatarUrl) return undefined
  const stateKey = statusOf(item)
  const ring = stateKey === "error" ? palette.red : stateKey === "normal" ? palette.greenBright : palette.orangeBright
  return <ZStack frame={{ width: accountIconSize, height: accountIconSize }} accessibilityHidden>
    <AccountAvatar item={item} diameter={accountIconSize - 2} />
    <Circle stroke={{ shapeStyle: ring, strokeStyle: { lineWidth: 1.15 } }}
      frame={{ width: accountIconSize, height: accountIconSize }} opacity={0.62} allowsHitTesting={false} />
  </ZStack>
}

export function accountFlowNode(item: Account, select: (uid: string) => void, demo: boolean, key: string, disabled = false): AccountFlowNode {
  const provider = accountProvider(item)
  const state = states[statusOf(item)]
  const site = sites[item.site].label
  return {
    key: `account-${key}`,
    title: `${accountName(item)}，${accountPlatforms[provider].name}，${site}，${state}`,
    hint: demo ? "查看演示账户" : "管理账户",
    disabled,
    action: () => switchAccountRow(() => select(item.uid)),
    content: <AccountMenuRow icon={item.error ? "error" : provider} avatar={menuAvatar(item)} title={accountName(item)}
      value={item.error ? state : site} danger={!!item.error} accent={provider} truncate disclosure />,
  }
}

type AccountPage = "manage" | "credits" | "details"

const glassCardRadius = 14
const glassCardShape = { type: "rect" as const, cornerRadius: glassCardRadius }

function GlassDetailCard({ children, danger = false }: { children: VirtualNode | (VirtualNode | false | null | undefined)[]; danger?: boolean }) {
  return <VStack alignment="leading" spacing={8} padding={{ horizontal: 12, vertical: 10 }}
    frame={{ maxWidth: "infinity", alignment: "leading" }}
    background={{ style: danger ? palette.glassDangerFill : palette.glassFill, shape: glassCardShape }}
    {...nativeGlass(glassCardShape)}
    overlay={<RoundedRectangle cornerRadius={glassCardRadius}
      stroke={{ shapeStyle: danger ? palette.glassDangerRim : palette.glassRim, strokeStyle: { lineWidth: 0.7 } }}
      allowsHitTesting={false} accessibilityHidden />}>
    {children}
  </VStack>
}

function MetaRow({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return <HStack spacing={8} frame={{ maxWidth: "infinity", alignment: "leading" }}>
    <Text font={11.5} foregroundStyle={palette.muted} fixedSize>{label}</Text>
    <Text font={11.5} fontWeight="medium" monospacedDigit={mono} foregroundStyle={palette.ink}
      lineLimit={2} truncationMode="middle" multilineTextAlignment="trailing"
      frame={{ maxWidth: "infinity", alignment: "trailing" }}>{value}</Text>
  </HStack>
}

function CreditsGauge({ credits, total, updated }: { credits?: number; total?: number; updated: string }) {
  const [revealed, setRevealed] = useState(false)
  const reveal = () => {
    if (revealed) return
    const update = () => setRevealed(true)
    try { void withAnimation(Animation.spring({ duration: 0.6, bounce: 0.14 }), update).catch(update) }
    catch { update() }
  }
  const unlimited = hasNumber(credits) && credits < 0
  const hasRatio = !unlimited && hasNumber(credits) && hasNumber(total) && total > 0
  const ratio = hasRatio ? Math.max(0, Math.min(1, credits / total)) : 0
  const pct = hasRatio ? Math.round(ratio * 100) : null
  const barColor = unlimited ? palette.green : ratio > 0.35 ? palette.greenBright : ratio > 0.12 ? palette.orangeBright : palette.red
  return <GlassDetailCard>
    <VStack alignment="leading" spacing={8} frame={{ maxWidth: "infinity", alignment: "leading" }} onAppear={reveal}>
      <HStack spacing={6} frame={{ maxWidth: "infinity", alignment: "leading" }}>
        <Text font={11} fontWeight="semibold" foregroundStyle={palette.muted} frame={{ maxWidth: "infinity", alignment: "leading" }}>剩余积分</Text>
        {pct !== null && <Text font={10.5} fontWeight="semibold" monospacedDigit foregroundStyle={barColor}
          padding={{ horizontal: 6, vertical: 2 }} background={{ style: palette.well, shape: "capsule" }}>{`${pct}%`}</Text>}
        {unlimited && <Text font={10.5} fontWeight="semibold" foregroundStyle={palette.green}
          padding={{ horizontal: 6, vertical: 2 }} background={{ style: palette.greenWash, shape: "capsule" }}>不限量</Text>}
      </HStack>
      <HStack alignment="firstTextBaseline" spacing={6} frame={{ maxWidth: "infinity", alignment: "leading" }}>
        <Text font={24} fontWeight="bold" monospacedDigit foregroundStyle={palette.ink}
          contentTransition="numericText" lineLimit={1} minScaleFactor={0.7}>
          {creditsText(credits) || "暂无数据"}
        </Text>
        {hasNumber(total) && !unlimited && <Text font={12} monospacedDigit foregroundStyle={palette.muted}>{`/ ${creditsText(total)}`}</Text>}
      </HStack>
      {(hasRatio || unlimited) && <VStack frame={{ maxWidth: "infinity", height: 7 }}
        background={{ style: palette.well, shape: "capsule" }}>
        <GeometryReader>{({ size }) => <ZStack alignment="leading" frame={{ width: size.width, height: 7 }}>
          <RoundedRectangle cornerRadius={3.5} fill={barColor}
            frame={{ width: Math.max(6, size.width * (unlimited ? 1 : ratio)), height: 7 }}
            scaleEffect={{ x: revealed ? 1 : 0.02, y: 1, anchor: "leading" }}
            animation={{ animation: Animation.spring({ duration: 0.62, bounce: 0.16 }), value: revealed }} />
        </ZStack>}</GeometryReader>
      </VStack>}
      {!!updated && <Text font={10.5} foregroundStyle={palette.faint}>{updated}</Text>}
    </VStack>
  </GlassDetailCard>
}

function AccountInfo({ item, page, busy, usage }: { item: Account; page: AccountPage; busy: boolean; usage?: AccountUsage }) {
  const updated = hasNumber(item.updatedAt) && Number.isFinite(new Date(item.updatedAt).getTime())
    ? `更新于 ${shortDate.format(item.updatedAt)}` : ""
  const siteInfo = sites[item.site]
  const stateKey = statusOf(item)
  const statusDot = stateKey === "error" ? palette.red : stateKey === "normal" ? palette.greenBright : palette.orangeBright
  const email = emailOf(item)
  return <VStack spacing={6} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
    <GlassDetailCard>
      <HStack spacing={10} frame={{ maxWidth: "infinity", alignment: "leading" }}>
        <ZStack frame={{ width: 36, height: 36 }}>
          <AccountAvatar item={item} diameter={34} />
          <Circle stroke={{ shapeStyle: statusDot, strokeStyle: { lineWidth: 1.4 } }} frame={{ width: 36, height: 36 }}
            opacity={0.55} allowsHitTesting={false} accessibilityHidden />
        </ZStack>
        <VStack alignment="leading" spacing={3} frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }}>
          <HStack spacing={6} frame={{ maxWidth: "infinity", alignment: "leading" }}>
            <Text font={14} fontWeight="semibold" foregroundStyle={palette.ink} lineLimit={1} minScaleFactor={0.8}
              accessibilityAddTraits="isHeader" frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }}>{accountName(item)}</Text>
            {busy ? <ProgressView controlSize="small" tint={palette.muted} frame={{ width: 14, height: 14 }} accessibilityHidden />
              : <Text font={10.5} fontWeight="medium" foregroundStyle={siteInfo.ink}
                padding={{ horizontal: 7, vertical: 2 }} background={{ style: siteInfo.fill, shape: "capsule" }} fixedSize>{siteInfo.label}</Text>}
          </HStack>
          <HStack spacing={5} frame={{ maxWidth: "infinity", alignment: "leading" }}>
            <Circle fill={statusDot} frame={{ width: 6, height: 6 }} accessibilityHidden />
            <Text font={11} foregroundStyle={palette.muted} lineLimit={1}>
              {busy ? "正在刷新状态…" : `${states[stateKey]} · ${item.enterpriseId ? "企业版" : "个人版"}${hasNumber(item.credits) ? ` · ${creditsText(item.credits)} 积分` : ""}`}
            </Text>
          </HStack>
        </VStack>
      </HStack>
    </GlassDetailCard>
    {!!item.error && <GlassDetailCard danger>
      <HStack spacing={6} frame={{ maxWidth: "infinity", alignment: "leading" }}>
        <Image systemName="exclamationmark.triangle.fill" font={12} foregroundStyle={palette.red} accessibilityHidden />
        <Text font={12} fontWeight="semibold" foregroundStyle={palette.red}>账号异常</Text>
      </HStack>
      <Text font={11.5} foregroundStyle={palette.red} multilineTextAlignment="leading" fixedSize={{ horizontal: false, vertical: true }}>{rowMessage(item.error)}</Text>
    </GlassDetailCard>}
    {page === "credits" && <CreditsGauge credits={item.credits} total={item.total} updated={updated} />}
    {page === "details" && <>
      <GlassDetailCard>
        <MetaRow label="站点与类型" value={`${siteInfo.label} · ${item.enterpriseId ? "企业版" : "个人版"}`} />
        <Hairline />
        <MetaRow label="UID" value={item.uid} mono />
        {!!email && <><Hairline /><MetaRow label="邮箱" value={email} /></>}
        {!!updated && <><Hairline /><MetaRow label="最近同步" value={updated.replace(/^更新于\s*/, "")} mono /></>}
      </GlassDetailCard>
      <GlassDetailCard>
        <AccountUsageDetails slices={usage?.get(item.uid)} />
      </GlassDetailCard>
    </>}
  </VStack>
}

export function AccountsPanel({ selected, demo, revision, onChanged, refreshing, authorize, usage, back, closing = false }: {
  selected: Account; demo: boolean; revision: number; onChanged: () => void; refreshing: boolean
  authorize: () => void; usage?: AccountUsage; back: () => void; closing?: boolean
}) {
  const provider = accountProvider(selected)
  const [feedback, setFeedback] = useState("")
  const [page, setPage] = useState<AccountPage>("manage")
  const removal = useAccountConfirmation()
  const mounted = useRef(true), deleting = useRef(false), blocked = useRef(refreshing)
  const selectedUid = selected.uid
  const deleteEpoch = useRef({ refreshing, revision, provider, demo, selectedUid, generation: 0 })
  const epoch = deleteEpoch.current
  if (epoch.refreshing !== refreshing || epoch.revision !== revision || epoch.provider !== provider
    || epoch.demo !== demo || epoch.selectedUid !== selectedUid)
    deleteEpoch.current = { refreshing, revision, provider, demo, selectedUid, generation: epoch.generation + 1 }
  blocked.current = refreshing || demo
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const failed = (error: unknown) => setFeedback(error instanceof Error ? error.message : String(error))
  const renderGeneration = deleteEpoch.current.generation
  const pendingGeneration = useRef<number>()
  const activeRemoval = !blocked.current && pendingGeneration.current === renderGeneration ? removal.pending : null
  useEffect(() => {
    if (!activeRemoval) removal.pending?.answer(false)
  }, [activeRemoval, removal.pending])
  async function requestRemove(item: Account) {
    if (!mounted.current || blocked.current || deleting.current || isDemoAccount(item.uid)
      || renderGeneration !== deleteEpoch.current.generation) return
    const existing = accounts().find(value => value.uid === item.uid && value.site === item.site)
    if (!existing) return
    const version = accountCredentialVersion(item.uid)
    if (version === null) return
    deleting.current = true
    pendingGeneration.current = renderGeneration
    try {
      const confirmed = await removal.ask(accountName(existing))
      if (!confirmed || !mounted.current || blocked.current
        || renderGeneration !== deleteEpoch.current.generation) return
      const current = accounts().find(value => value.uid === item.uid && value.site === existing.site)
      if (!current || accountCredentialVersion(item.uid) !== version) {
        setFeedback("账户已变化，本次删除已取消，请重新选择。")
        return
      }
      try { removeAccount(item.uid) } finally { onChanged() }
    } catch (error) { if (mounted.current) failed(error) }
    finally { deleting.current = false }
  }
  const goBack: GraphChoice = { icon: "back", title: "返回", variant: "ghost", retract: true, label: "返回账户列表", action: () => switchAccountRow(back) }
  if (feedback) return <AccountGraphCard provider={provider} closing={closing} notice={{ error: feedback }} choices={[goBack]} />
  if (activeRemoval) return <AccountConfirmation provider={provider} decision={activeRemoval} kind="remove" removeUid={selectedUid} />
  const show = (next: AccountPage) => () => switchAccountRow(() => setPage(next))
  return <AccountGraphCard key={page} provider={provider} closing={closing}
    header={<AccountInfo item={selected} page={page} busy={refreshing} usage={usage} />}
    choices={page !== "manage" ? [{ icon: "back", title: "返回", variant: "ghost", retract: true, label: "返回账号管理", action: show("manage") }] : [
      { icon: "credits", title: "查看剩余积分", disclosure: true, action: show("credits") },
      { icon: "account", title: "账号详情", disclosure: true, detail: "查看账号资料与近 7 天调用记录", action: show("details") },
      ...(!demo ? [
        { icon: "renew" as const, title: "重新授权", disclosure: true, variant: "action" as const, detail: `为${accountName(selected)}选择登录方式`, disabled: refreshing, action: authorize },
        { icon: "remove" as const, title: "删除账号", disclosure: true, danger: true, disabled: refreshing,
          detail: `确认后移除${accountName(selected)}及登录凭据，保留请求历史`, action: () => requestRemove(selected) },
      ] : []),
      goBack,
    ]} />
}
