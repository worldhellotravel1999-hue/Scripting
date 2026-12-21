import { Capsule, Circle, HStack, Image, PathShape, ProgressView, Rectangle, RoundedRectangle, ScrollView, Text, VStack, ZStack, useEffect, useRef, useState, type DragGesture, type DynamicShapeStyle, type VirtualNode } from "scripting"
import type { Account } from "../local/store"
import { AccountChartCapsule, accountChartControlsWidth, type AccountChartControls } from "./AccountChartCapsule"
import { switchAccountRow } from "./AccountGraph"
import { accountPlatforms } from "./AccountMenuRow"
import { AccountAvatar } from "./Accounts"
import { PressButton } from "./ActionControls"
import { layout, matrixTones, modelPalette, nativeGlass, palette } from "./DashboardTheme"
import { BackupMark, RotationMark } from "./ModelActionIcons"
import type { ModelActions } from "./Sync"
import { accountMatchesProvider, accountProvider, type AccountProvider } from "./accountGraphLayout"
import type { ModelProvider } from "./providerModelLayout"

const target = layout.hitTarget
const tapSize = { width: layout.accountControlWidth, height: target }
const controlsWidth = 2 * (tapSize.width + layout.accountControlPadding) + layout.accountControlDivider
const branchInset = layout.accountControlPadding + tapSize.width / 2
const capsuleTop = 4
const capsuleCenter = capsuleTop + target / 2
const headerHeight = 54
const sourceCenter = 35
const accountRowHeight = 50
const cardRadius = 11
const cardShape = { type: "rect" as const, cornerRadius: cardRadius }

const lineOpen = Animation.easeOut(0.26)
const lineClose = Animation.easeOut(0.18).delay(0.06)
const capsuleOpen = Animation.spring({ duration: 0.38, bounce: 0.22 }).delay(0.10)
const capsuleClose = Animation.easeIn(0.14)
const titleHide = Animation.easeOut(0.16)
const titleShow = Animation.spring({ duration: 0.32, bounce: 0.1 }).delay(0.06)
const branchStemOpen = Animation.easeOut(0.22)
const branchStemClose = Animation.easeOut(0.14)

const siteLabels: Record<Account["site"], string> = {
  cn: "国内",
  intl: "国际",
  workbuddy: "旧国际",
  raccoon: "官网",
}

function accountSubtitle(account: Account): string {
  const platform = accountPlatforms[accountProvider(account)].name
  const parts = [`${platform} · ${siteLabels[account.site]}`]
  if (typeof account.credits === "number" && Number.isFinite(account.credits)) {
    parts.push(account.credits < 0 ? "不限量" : `${account.credits.toLocaleString("zh-CN")} 积分`)
  }
  if (account.enabled === false) parts.push("未授权")
  else if (account.error) parts.push("异常")
  return parts.join(" · ")
}

function accountStatusDot(account: Account): DynamicShapeStyle {
  if (account.error) return palette.red
  if (account.enabled === false) return palette.orangeBright
  if (typeof account.credits === "number" && Number.isFinite(account.credits)) return palette.greenBright
  return palette.muted
}

function SourceMark({ image, active, flowActive, brand, activeProvider }: {
  image: UIImage | null; active: boolean; flowActive: boolean; brand: string; activeProvider?: AccountProvider
}) {
  const effectiveBrand = activeProvider ? accountPlatforms[activeProvider].name : brand
  const wash = effectiveBrand === "CodeBuddy" ? palette.blueWashStrong : palette.greenWash
  const ring: DynamicShapeStyle = activeProvider ? accountPlatforms[activeProvider].ink
    : effectiveBrand === "CodeBuddy" ? palette.blue : palette.green
  const anim = active ? Animation.spring({ duration: 0.36, bounce: 0.24 }) : Animation.easeOut(0.18)
  const badgeAnim = flowActive ? Animation.spring({ duration: 0.32, bounce: 0.32 }) : Animation.easeOut(0.14)
  return <ZStack frame={{ width: 38, height: 38 }} accessibilityHidden>
    <Circle stroke={{ shapeStyle: ring, strokeStyle: { lineWidth: 1 } }} frame={{ width: 38, height: 38 }}
      opacity={active ? 0.3 : 0} scaleEffect={active ? 1 : 0.72}
      animation={{ animation: anim, value: active }} allowsHitTesting={false} />
    <ZStack frame={{ width: 32, height: 32 }}
      background={{ style: palette.glassElevated, shape: "circle" }}
      {...nativeGlass("circle")}
      overlay={<Circle stroke={{ shapeStyle: active ? ring : palette.glassRim, strokeStyle: { lineWidth: active ? 1.15 : 0.7 } }}
        opacity={active ? 0.78 : 0.9} animation={{ animation: anim, value: active }}
        allowsHitTesting={false} accessibilityHidden />}>
      <Circle fill={wash} frame={{ width: 32, height: 32 }}
        opacity={active ? 0.85 : 0} scaleEffect={active ? 1 : 0.65}
        animation={{ animation: anim, value: active }} />
      {image ? <Image image={image} renderingMode="original" resizable scaleToFit interpolation="high" antialiased
        frame={{ width: 21, height: 21 }} background={palette.logoPaper} clipShape="circle"
        scaleEffect={active ? 1.06 : 1} animation={{ animation: anim, value: active }} /> :
        <Image systemName="square.grid.2x2" font="caption" foregroundStyle={palette.blue} frame={{ width: 21, height: 21 }}
          background={palette.surface} clipShape="circle" />}
    </ZStack>
    <ZStack frame={{ width: 13, height: 13 }} offset={{ x: 11.5, y: 11.5 }}
      background={{ style: palette.surface, shape: "circle" }}
      overlay={<Circle stroke={{ shapeStyle: ring, strokeStyle: { lineWidth: 0.8 } }} opacity={0.55} allowsHitTesting={false} />}
      opacity={flowActive ? 1 : 0} scaleEffect={flowActive ? 1 : 0.2}
      animation={{ animation: badgeAnim, value: flowActive }} allowsHitTesting={false}>
      <Image systemName="xmark" font={6.5} fontWeight="bold" foregroundStyle={ring} />
    </ZStack>
  </ZStack>
}

function AccountBranchRow({ account, selected, last, index, revealed, busy, onSelect }: {
  account?: Account; selected: boolean; last: boolean; index: number; revealed: boolean; busy: boolean; onSelect: () => void
}) {
  const title = account ? account.nickname.trim() || account.uid : "自动轮询"
  const subtitle = account ? accountSubtitle(account) : "按可用额度自动分配，限流自动切换"
  const lineDelay = 0.04 + Math.min(index, 8) * 0.042
  const cardDelay = 0.07 + Math.min(index, 8) * 0.046
  const strokeTone: DynamicShapeStyle = selected ? modelPalette.accent : modelPalette.edge
  const branchStroke = {
    shapeStyle: strokeTone,
    strokeStyle: { lineWidth: selected ? 1.35 : 1, lineCap: "round" as const, lineJoin: "round" as const },
  }
  const trunkStroke = {
    shapeStyle: modelPalette.edge,
    strokeStyle: { lineWidth: 1, lineCap: "round" as const, lineJoin: "round" as const },
  }

  return <HStack spacing={0} alignment="center"
    frame={{ minWidth: 0, maxWidth: "infinity", minHeight: accountRowHeight, maxHeight: accountRowHeight, alignment: "trailing" }}>
    <VStack spacing={0} padding={{ vertical: 3 }}
      frame={{ minWidth: 0, maxWidth: "infinity", minHeight: accountRowHeight, alignment: "center" }}
      opacity={revealed ? 1 : 0}
      scaleEffect={{ x: revealed ? 1 : 0.78, y: revealed ? 1 : 0.78, anchor: "trailing" }}
      offset={{ x: revealed ? 0 : 14, y: revealed ? 0 : -2 }}
      animation={{ animation: revealed ? Animation.spring({ duration: 0.4, bounce: 0.24 }).delay(cardDelay) : Animation.easeIn(0.1), value: revealed }}>
      <PressButton title={title} disabled={busy} value={selected ? "已选中" : undefined}
        hint={account ? `固定使用 ${title}` : "开启多账号自动轮询"} feedbackScale={0.975} action={onSelect}>
        <HStack spacing={9} padding={{ horizontal: 10, vertical: 6 }}
          frame={{ minWidth: 0, maxWidth: "infinity", minHeight: accountRowHeight - 6, alignment: "leading" }}
          contentShape="rect"
          background={{ style: selected ? modelPalette.selected : palette.glassElevated, shape: cardShape }}
          {...nativeGlass(cardShape)}
          overlay={<RoundedRectangle cornerRadius={cardRadius}
            stroke={{ shapeStyle: selected ? modelPalette.accent : palette.glassRim, strokeStyle: { lineWidth: selected ? 1.05 : 0.7 } }}
            opacity={selected ? 0.62 : 0.9} allowsHitTesting={false} accessibilityHidden />}>
          <ZStack frame={{ width: 28, height: 28 }} accessibilityHidden>
            {account ? <>
              <AccountAvatar item={account} diameter={26} />
              <Circle fill={accountStatusDot(account)} frame={{ width: 7.5, height: 7.5 }} offset={{ x: 9.5, y: 9.5 }}
                overlay={<Circle stroke={{ shapeStyle: palette.surface, strokeStyle: { lineWidth: 1.3 } }} allowsHitTesting={false} />} />
            </> : <ZStack frame={{ width: 28, height: 28 }}
              background={{ style: selected ? palette.greenWash : palette.well, shape: "circle" }}>
              <RotationMark active={selected} size={19} />
            </ZStack>}
          </ZStack>
          <VStack alignment="leading" spacing={1.5} frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }}>
            <Text font={12.5} fontWeight={selected ? "semibold" : "medium"}
              foregroundStyle={selected ? modelPalette.selectedInk : modelPalette.ink}
              lineLimit={1} minScaleFactor={0.82} truncationMode="tail"
              frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }}>{title}</Text>
            <Text font={10} foregroundStyle={account?.error ? palette.red : modelPalette.muted}
              lineLimit={1} minScaleFactor={0.8} truncationMode="tail"
              frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }}>{subtitle}</Text>
          </VStack>
          {selected && <HStack spacing={3} padding={{ horizontal: 6, vertical: 2.5 }} fixedSize
            background={{ style: account ? palette.blueWashStrong : palette.greenWash, shape: "capsule" }}>
            <Image systemName="checkmark" font={9.5} fontWeight="bold"
              foregroundStyle={account ? modelPalette.selectedInk : palette.green} accessibilityHidden />
            <Text font={9.5} fontWeight="semibold"
              foregroundStyle={account ? modelPalette.selectedInk : palette.green} lineLimit={1}>
              {account ? "固定" : "轮询"}
            </Text>
          </HStack>}
        </HStack>
      </PressButton>
    </VStack>

    {/* Organic curved right-side branch connecting down from the Rotation button */}
    <ZStack alignment="topLeading" frame={{ width: 16, height: accountRowHeight }}
      allowsHitTesting={false} accessibilityHidden>
      <PathShape stroke={trunkStroke} frame={{ width: 16, height: accountRowHeight }}
        trim={{ from: 0, to: revealed ? 1 : 0 }}
        animation={{ animation: revealed ? Animation.easeOut(0.22).delay(lineDelay) : Animation.easeOut(0.13).delay(0.05), value: revealed }}
        draw={(path, size) => {
          const x = size.width - 1.2, mid = size.height / 2, r = 6
          if (!last) {
            path.move({ x, y: 0 }).addLine({ x, y: size.height })
          } else {
            path.move({ x, y: 0 }).addLine({ x, y: Math.max(0, mid - r) })
          }
        }} />
      <PathShape stroke={branchStroke} frame={{ width: 16, height: accountRowHeight }}
        trim={{ from: 0, to: revealed ? 1 : 0 }}
        animation={{ animation: revealed ? Animation.easeOut(0.24).delay(lineDelay + 0.02) : Animation.easeOut(0.13).delay(0.03), value: revealed }}
        draw={(path, size) => {
          const x = size.width - 1.2, mid = size.height / 2, r = 6
          path.move({ x, y: Math.max(0, mid - r) })
          path.addQuadCurve({ x: 1.5, y: mid }, { x, y: mid })
        }} />
      <Circle fill={selected ? modelPalette.accent : modelPalette.edge}
        frame={{ width: selected ? 6 : 4, height: selected ? 6 : 4 }}
        position={{ x: 14.8, y: accountRowHeight / 2 }}
        opacity={revealed ? (selected ? 1 : 0.72) : 0} scaleEffect={revealed ? 1 : 0.15}
        animation={{ animation: revealed ? Animation.spring({ duration: 0.34, bounce: 0.36 }).delay(lineDelay + 0.06) : Animation.easeIn(0.09).delay(0.02), value: revealed }} />
    </ZStack>
    <Rectangle fill="clear" frame={{ width: Math.max(0, branchInset - 1.2), height: accountRowHeight }}
      allowsHitTesting={false} accessibilityHidden />
  </HStack>
}

function AccountBranch({ items, provider, actions, height, closing, close }: {
  items: Account[]; provider: ModelProvider; actions: ModelActions; height: number; closing: boolean; close: () => void
}) {
  const [revealed, setRevealed] = useState(false)
  useEffect(() => {
    if (closing) {
      setRevealed(false)
      return
    }
    setRevealed(false)
    const timer = setTimeout(() => {
      try { setRevealed(true) }
      catch {}
    }, 36)
    return () => clearTimeout(timer)
  }, [provider, items.length, closing])

  const ordered = [
    ...items.filter(item => accountMatchesProvider(item, provider)),
    ...items.filter(item => !accountMatchesProvider(item, provider)),
  ]
  const rows: Array<Account | undefined> = [undefined, ...ordered]
  const overflow = rows.length * accountRowHeight > height

  return <ScrollView key="account-branch" axes="vertical" accessibilityLabel="选择账号路由"
    frame={{ minWidth: 0, maxWidth: "infinity", minHeight: height, maxHeight: height }}
    transition={Transition.opacity().combined(Transition.scale(0.95, "topTrailing"))}
    scrollBounceBehavior="basedOnSize" scrollIndicator={overflow ? "visible" : "hidden"}>
    <VStack spacing={0} alignment="trailing" frame={{ minWidth: 0, maxWidth: "infinity", alignment: "trailing" }}>
      {rows.map((account, index) => {
        const selected = account ? !actions.rotation && actions.fixedUid === account.uid : actions.rotation
        return <AccountBranchRow key={account ? `account-${account.uid}` : "rotation"}
          account={account} selected={selected} last={index === rows.length - 1}
          index={index} revealed={revealed} busy={actions.busy}
          onSelect={() => { if (actions.chooseAccount(account)) close() }} />
      })}
    </VStack>
  </ScrollView>
}

export function ModelTreePanel({ count, provider, brand, image, items, actions, height: treeHeight, maxHeight, swipeGesture, children, account, flow, flowLabel }: {
  count: number; provider: ModelProvider; brand: string; image: UIImage | null
  items: Account[]; actions: ModelActions; height: number; maxHeight: number
  swipeGesture: DragGesture; children: VirtualNode; account: AccountChartControls
  flow?: VirtualNode; flowLabel?: string
}) {
  const [open, setOpen] = useState(false)
  const [branchClosing, setBranchClosing] = useState(false)
  const branchCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [controlsOpen, setControlsOpen] = useState(false)
  useEffect(() => () => { if (branchCloseTimer.current !== null) clearTimeout(branchCloseTimer.current) }, [])
  const flowActive = !!flow

  useEffect(() => {
    if (!flowActive) return
    try {
      setControlsOpen(false)
      setOpen(false)
    } catch (error) { console.warn("收起来源账号按钮失败", error) }
  }, [flowActive])

  const expanded = open && !!items.length && !flowActive
  const desiredBranchHeight = (items.length + 1) * accountRowHeight
  const height = expanded ? Math.min(Math.max(maxHeight, 220), desiredBranchHeight) : treeHeight
  const showBranch = (next: boolean) => {
    if (branchCloseTimer.current !== null) {
      clearTimeout(branchCloseTimer.current)
      branchCloseTimer.current = null
    }
    if (next) {
      setBranchClosing(false)
      switchAccountRow(() => {
        setControlsOpen(false)
        setOpen(true)
      }, Animation.spring({ duration: 0.32, bounce: 0.14 }))
      return
    }
    if (!open) return
    setBranchClosing(true)
    branchCloseTimer.current = setTimeout(() => {
      branchCloseTimer.current = null
      switchAccountRow(() => {
        setOpen(false)
        setBranchClosing(false)
      }, Animation.spring({ duration: 0.28, bounce: 0.1 }))
    }, 190)
  }
  const close = () => showBranch(false)

  const { busy, notice, cloudSync, rotation } = actions
  const fixed = items.find(item => item.uid === actions.fixedUid)
  const fixedMode = !rotation && !!fixed
  const fixedName = fixed ? (fixed.nickname.trim() || fixed.uid) : ""
  const controlsVisible = controlsOpen || flowActive
  const activeInk: DynamicShapeStyle = account.activeProvider ? accountPlatforms[account.activeProvider].ink : accountPlatforms[provider].ink
  const stemFill: DynamicShapeStyle = flowActive ? activeInk : modelPalette.edge
  const rightConnectorTone: DynamicShapeStyle = expanded || fixedMode ? modelPalette.accent : modelPalette.edge

  const status = notice?.text ?? (flowActive
    ? (flowLabel ?? "账户")
    : fixedMode
      ? (count > 0 ? `${count} · 固定 ${fixedName}` : `固定 ${fixedName}`)
      : count > 0 ? `共 ${count} 个模型` : "")

  const activateCenter = () => {
    if (flowActive) {
      if (account.activeProvider) account.toggleAccount(account.activeProvider)
      return
    }
    if (expanded) setOpen(false)
    switchAccountRow(() => setControlsOpen(current => !current), Animation.spring({ duration: 0.34, bounce: 0.16 }))
  }

  return <VStack spacing={0} frame={{ minWidth: 0, maxWidth: "infinity" }}>
    {/* Single minimalist header: non-overlapping ZStack so every capsule & center mark has clean hit-testing */}
    <ZStack alignment="top" frame={{ minWidth: 0, maxWidth: "infinity", minHeight: headerHeight, maxHeight: headerHeight }}
      contentShape="rect" simultaneousGesture={!flowActive && !expanded && !count && items.length ? swipeGesture : undefined}>

      {/* Layer 1: Curved connector lines (purely visual, never intercept touches) */}
      <PathShape stroke={{ shapeStyle: rightConnectorTone, strokeStyle: { lineWidth: expanded ? 1.25 : 1, lineCap: "round" } }}
        animation={{ animation: Animation.easeOut(0.22), value: expanded || fixedMode }}
        allowsHitTesting={false} accessibilityHidden draw={(path, size) => {
          const start = size.width / 2, end = size.width - controlsWidth
          const reach = Math.max(0, (end - start) / 2)
          path.move({ x: start, y: sourceCenter }).addLine({ x: end - reach, y: sourceCenter })
          path.addCurve({ x: end, y: capsuleCenter }, { x: end - 4, y: sourceCenter }, { x: end - reach + 4, y: capsuleCenter })
        }} />
      <PathShape stroke={{ shapeStyle: activeInk, strokeStyle: { lineWidth: flowActive ? 1.25 : 1.05, lineCap: "round" } }}
        trim={{ from: 0, to: controlsVisible ? 1 : 0 }}
        animation={{ animation: controlsVisible ? lineOpen : lineClose, value: controlsVisible }}
        allowsHitTesting={false} accessibilityHidden draw={(path, size) => {
          const start = size.width / 2, end = accountChartControlsWidth
          const reach = Math.max(0, (start - end) / 2)
          path.move({ x: start, y: sourceCenter }).addLine({ x: end + reach, y: sourceCenter })
          path.addCurve({ x: end, y: capsuleCenter }, { x: end + 4, y: sourceCenter }, { x: end + reach - 4, y: capsuleCenter })
        }} />

      {/* Layer 2: Quiet top-left title & bottom center stem (non-interactive, sits cleanly above SourceMark) */}
      <VStack spacing={0} frame={{ minWidth: 0, maxWidth: "infinity", minHeight: headerHeight, maxHeight: headerHeight }}
        allowsHitTesting={false}>
        <HStack spacing={4} padding={{ trailing: controlsWidth + 8 }}
          frame={{ minWidth: 0, maxWidth: "infinity", minHeight: 16, maxHeight: 16, alignment: "leading" }}
          opacity={controlsVisible ? 0 : 1}
          offset={{ x: controlsVisible ? -10 : 0, y: 0 }}
          animation={{ animation: controlsVisible ? titleHide : titleShow, value: controlsVisible }}>
          <ZStack frame={{ width: 13, height: 13 }} accessibilityHidden>
            <Circle fill={matrixTones.blue.ink} />
            <Image systemName="square.grid.3x3" font={6.5} fontWeight="bold" foregroundStyle={palette.band} />
          </ZStack>
          <Text font={11} fontWeight="semibold" foregroundStyle={modelPalette.ink} lineLimit={1}
            accessibilityAddTraits="isHeader">模型图</Text>
          {!!status && <Text font={10} foregroundStyle={notice ? palette[notice.tone] : fixedMode ? modelPalette.selectedInk : modelPalette.muted}
            monospacedDigit lineLimit={1} minScaleFactor={0.7} allowsTightening truncationMode="tail"
            frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }}
            contentTransition="opacity" animation={{ animation: Animation.easeOut(0.16), value: status }}>{status}</Text>}
        </HStack>
        <Rectangle fill="clear" frame={{ width: 18, height: headerHeight - 22 }} accessibilityHidden />
        <Rectangle fill={(!!count || flowActive) && !expanded ? stemFill : "clear"}
          frame={{ width: flowActive ? 1.25 : 1, height: 6 }}
          opacity={flowActive ? 0.85 : 1}
          scaleEffect={{ x: 1, y: (!!count || flowActive) && !expanded ? 1 : 0, anchor: "top" }}
          animation={{ animation: Animation.easeOut(0.22), value: (!!count || flowActive) && !expanded }}
          accessibilityHidden />
      </VStack>

      {/* Vertical drop-stem growing cleanly from the Rotation button into AccountBranch */}
      <HStack spacing={0} frame={{ minWidth: 0, maxWidth: "infinity", minHeight: headerHeight, maxHeight: headerHeight, alignment: "topTrailing" }}
        allowsHitTesting={false} accessibilityHidden>
        <Rectangle fill="clear" frame={{ minWidth: 0, maxWidth: "infinity", height: 1 }} />
        <Rectangle fill={modelPalette.edge}
          frame={{ width: 1, height: Math.max(0, headerHeight - capsuleTop - target) }}
          padding={{ top: capsuleTop + target, trailing: branchInset - 0.5 }}
          opacity={expanded ? 1 : 0}
          scaleEffect={{ x: 1, y: expanded ? 1 : 0, anchor: "top" }}
          animation={{ animation: expanded ? branchStemOpen : branchStemClose, value: expanded }} />
      </HStack>

      {/* Layer 3: Left unfolding AccountChartCapsule + Right 2-button glass capsule (symmetrical, zero overlap) */}
      <HStack spacing={0} alignment="top" padding={{ top: capsuleTop }}
        frame={{ minWidth: 0, maxWidth: "infinity", minHeight: headerHeight, maxHeight: headerHeight }}>
        <HStack spacing={0} fixedSize
          opacity={controlsVisible ? 1 : 0}
          scaleEffect={{ x: controlsVisible ? 1 : 0.62, y: controlsVisible ? 1 : 0.62, anchor: "trailing" }}
          offset={{ x: controlsVisible ? 0 : 16, y: 0 }}
          allowsHitTesting={controlsVisible} accessibilityHidden={!controlsVisible}
          animation={{ animation: controlsVisible ? capsuleOpen : capsuleClose, value: controlsVisible }}>
          <AccountChartCapsule controls={account} />
        </HStack>

        <Rectangle fill="clear" frame={{ minWidth: 0, maxWidth: "infinity", height: 1 }}
          allowsHitTesting={false} accessibilityHidden />

        <HStack spacing={0} fixedSize padding={{ horizontal: layout.accountControlPadding }}
          background={{ style: palette.glassFill, shape: "capsule" }}
          {...nativeGlass("capsule")}
          overlay={<Capsule stroke={{ shapeStyle: palette.glassRim, strokeStyle: { lineWidth: 0.75 } }}
            allowsHitTesting={false} accessibilityHidden />}>
          <PressButton title="云备份" value={busy ? "处理中" : cloudSync ? "已开启" : "已关闭"} disabled={busy}
            feedbackScale={0.9} action={() => { if (expanded) close(); if (controlsOpen) setControlsOpen(false); return actions.changeSync() }}>
            <ZStack frame={tapSize} contentShape="rect" accessibilityHidden>
              {busy ? <ProgressView controlSize="small" tint={palette.blue} /> : <BackupMark active={cloudSync} size={22} />}
            </ZStack>
          </PressButton>
          <Rectangle fill={modelPalette.edge} frame={{ width: layout.accountControlDivider, height: 17 }}
            accessibilityHidden allowsHitTesting={false} />
          <PressButton title="账号轮询" value={rotation ? "自动轮询" : `固定：${fixedName || "未选择"}`}
            hint={flowActive ? "返回模型图后可选择账号轮询" : expanded ? "收起账号列表" : "展开选择自动轮询或固定账号"}
            disabled={busy || !items.length || flowActive} feedbackScale={0.9}
            action={() => showBranch(!expanded)}>
            <ZStack frame={tapSize} contentShape="rect" accessibilityHidden>
              <Circle fill={expanded ? palette.blueWashStrong : palette.well} frame={{ width: 32, height: 32 }}
                opacity={expanded ? 0.9 : fixedMode ? 0.6 : 0}
                scaleEffect={expanded || fixedMode ? 1 : 0.56}
                animation={{ animation: Animation.spring({ duration: 0.34, bounce: 0.24 }), value: expanded || fixedMode }} />
              <RotationMark active={!flowActive && !!items.length && (rotation || expanded)} size={22} />
              <Circle fill={fixedMode ? palette.blue : palette.greenBright}
                frame={{ width: 5, height: 5 }} offset={{ x: 10.5, y: -9.5 }}
                opacity={!flowActive && !!items.length ? 0.9 : 0}
                scaleEffect={!flowActive && !!items.length ? 1 : 0.2}
                animation={{ animation: Animation.spring({ duration: 0.3, bounce: 0.28 }), value: `${flowActive}-${fixedMode}-${items.length > 0}` }} />
            </ZStack>
          </PressButton>
        </HStack>
      </HStack>

      {/* Layer 4: Compact centered SourceMark button (only 48x38, sits cleanly below title and between both capsules) */}
      <VStack spacing={0} padding={{ top: 16 }} fixedSize>
        <PressButton title={flowActive ? "返回模型图" : "账号设置"} value={controlsVisible ? "已展开" : "已收起"}
          hint={flowActive ? "收起登录与账号管理" : controlsVisible ? "收起来源账号按钮" : "展开来源账号按钮"}
          feedbackScale={0.9} action={activateCenter}>
          <ZStack frame={{ width: 48, height: 38 }} contentShape="circle" accessibilityHidden>
            <SourceMark image={image} active={controlsVisible} flowActive={flowActive} brand={brand} activeProvider={account.activeProvider} />
          </ZStack>
        </PressButton>
      </VStack>
    </ZStack>

    {/* Body: outer ZStack keeps hit-testing enabled whenever !flowActive so AccountBranch is 100% clickable! */}
    <ZStack alignment="topLeading" frame={{ minWidth: 0, maxWidth: "infinity" }}>
      {height > 0 && <ZStack alignment="topTrailing" frame={{ minWidth: 0, maxWidth: "infinity", minHeight: height, maxHeight: height }}
        opacity={flowActive ? 0 : 1} allowsHitTesting={!flowActive} accessibilityHidden={flowActive}>
        {/* Keep the chart mounted so reopening its account branch restores scroll position. */}
        <VStack spacing={0} frame={{ minWidth: 0, maxWidth: "infinity" }}
          opacity={expanded ? 0 : 1}
          scaleEffect={expanded ? 0.97 : 1}
          animation={{ animation: Animation.easeOut(0.2), value: expanded }}
          allowsHitTesting={!expanded} accessibilityHidden={expanded}>
          {children}
        </VStack>
        {expanded && <AccountBranch items={items} provider={provider} actions={actions} height={height} closing={branchClosing} close={close} />}
      </ZStack>}
      {!!flow && <VStack key="account-inline-flow" spacing={0} padding={{ top: 0 }}
        frame={{ minWidth: 0, maxWidth: "infinity", alignment: "topLeading" }}
        transition={Transition.opacity().combined(Transition.scale(0.96, "top")).combined(Transition.move("top"))}>
        {flow}
      </VStack>}
    </ZStack>
  </VStack>
}
