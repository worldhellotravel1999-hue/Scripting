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
const branchCloseDurationMs = 185
const cardRadius = 11
const cardShape = { type: "rect" as const, cornerRadius: cardRadius }

const lineOpen = Animation.easeOut(0.26)
const lineClose = Animation.easeIn(0.18).delay(0.03)
const capsuleOpen = Animation.spring({ duration: 0.38, bounce: 0.22 }).delay(0.10)
const capsuleClose = Animation.easeIn(0.15)
const titleHide = Animation.easeOut(0.16)
const titleShow = Animation.spring({ duration: 0.32, bounce: 0.1 }).delay(0.07)
const branchStemOpen = Animation.easeOut(0.22)
const branchStemClose = Animation.easeIn(0.14).delay(0.04)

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

function AccountBranchRow({ account, selected, last, index, rowCount, active, closing, busy, onSelect }: {
  account?: Account; selected: boolean; last: boolean; index: number; rowCount: number; active: boolean; closing: boolean; busy: boolean; onSelect: () => void
}) {
  const title = account ? account.nickname.trim() || account.uid : "自动轮询"
  const subtitle = account ? accountSubtitle(account) : "按可用额度自动分配，限流自动切换"
  const lineDelay = 0.04 + Math.min(index, 8) * 0.042
  const cardDelay = 0.07 + Math.min(index, 8) * 0.046
  const revStep = Math.min(Math.max(0, rowCount - 1 - index), 8) * 0.016
  const cardAnim = closing
    ? Animation.easeIn(0.12).delay(revStep)
    : Animation.spring({ duration: 0.38, bounce: 0.2 }).delay(cardDelay)
  const trunkAnim = closing
    ? Animation.easeIn(0.14).delay(0.02 + revStep)
    : Animation.easeOut(0.22).delay(lineDelay)
  const curveAnim = closing
    ? Animation.easeIn(0.14).delay(0.015 + revStep)
    : Animation.easeOut(0.24).delay(lineDelay + 0.02)
  const dotAnim = closing
    ? Animation.easeIn(0.11).delay(0.01 + revStep)
    : Animation.spring({ duration: 0.34, bounce: 0.36 }).delay(lineDelay + 0.06)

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
      opacity={active ? 1 : 0}
      scaleEffect={active ? 1 : 0.92}
      offset={{ x: active ? 0 : 10, y: active ? 0 : -3 }}
      allowsHitTesting={active}
      animation={{ animation: cardAnim, value: active }}>
      <PressButton title={title} disabled={busy || closing} value={selected ? "已选中" : undefined}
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
        trim={{ from: 0, to: active ? 1 : 0 }}
        animation={{ animation: trunkAnim, value: active }}
        draw={(path, size) => {
          const x = size.width - 1.2, mid = size.height / 2, r = 6
          if (!last) {
            path.move({ x, y: 0 }).addLine({ x, y: size.height })
          } else {
            path.move({ x, y: 0 }).addLine({ x, y: Math.max(0, mid - r) })
          }
        }} />
      <PathShape stroke={branchStroke} frame={{ width: 16, height: accountRowHeight }}
        trim={{ from: 0, to: active ? 1 : 0 }}
        animation={{ animation: curveAnim, value: active }}
        draw={(path, size) => {
          const x = size.width - 1.2, mid = size.height / 2, r = 6
          path.move({ x, y: Math.max(0, mid - r) })
          path.addQuadCurve({ x: 1.5, y: mid }, { x, y: mid })
        }} />
      <Circle fill={selected ? modelPalette.accent : modelPalette.edge}
        frame={{ width: selected ? 6 : 4, height: selected ? 6 : 4 }}
        position={{ x: 14.8, y: accountRowHeight / 2 }}
        opacity={active ? (selected ? 1 : 0.72) : 0} scaleEffect={active ? 1 : 0.15}
        animation={{ animation: dotAnim, value: active }} />
    </ZStack>
    <Rectangle fill="clear" frame={{ width: Math.max(0, branchInset - 1.2), height: accountRowHeight }}
      allowsHitTesting={false} accessibilityHidden />
  </HStack>
}

function AccountBranch({ items, provider, actions, height, closing, close }: {
  items: Account[]; provider: ModelProvider; actions: ModelActions; height: number; closing: boolean; close: () => void
}) {
  const [entered, setEntered] = useState(false)
  const triggerReveal = () => setEntered(current => current ? current : true)
  useEffect(() => {
    const timer = setTimeout(() => {
      try { void withAnimation(Animation.easeOut(0.01), triggerReveal).catch(triggerReveal) }
      catch { triggerReveal() }
    }, 24)
    return () => clearTimeout(timer)
  }, [])

  const active = entered && !closing
  const ordered = [
    ...items.filter(item => accountMatchesProvider(item, provider)),
    ...items.filter(item => !accountMatchesProvider(item, provider)),
  ]
  const rows: Array<Account | undefined> = [undefined, ...ordered]
  const overflow = rows.length * accountRowHeight > height

  return <ScrollView key="account-branch" axes="vertical" accessibilityLabel="选择账号路由"
    frame={{ minWidth: 0, maxWidth: "infinity", minHeight: height, maxHeight: height }}
    scrollBounceBehavior="basedOnSize" scrollIndicator={overflow ? "visible" : "hidden"}
    onAppear={triggerReveal}>
    <VStack spacing={0} alignment="trailing" frame={{ minWidth: 0, maxWidth: "infinity", alignment: "trailing" }}>
      {rows.map((account, index) => {
        const selected = account ? !actions.rotation && actions.fixedUid === account.uid : actions.rotation
        return <AccountBranchRow key={account ? `account-${account.uid}` : "rotation"}
          account={account} selected={selected} last={index === rows.length - 1}
          index={index} rowCount={rows.length} active={active} closing={closing} busy={actions.busy}
          onSelect={() => { if (actions.chooseAccount(account)) close() }} />
      })}
    </VStack>
  </ScrollView>
}

export function ModelTreePanel({ count, pricingSummary, provider, brand, image, items, actions, height: treeHeight, maxHeight, swipeGesture, children, account, flow, flowClosing = false, flowLabel }: {
  count: number; pricingSummary?: string; provider: ModelProvider; brand: string; image: UIImage | null
  items: Account[]; actions: ModelActions; height: number; maxHeight: number
  swipeGesture: DragGesture; children: VirtualNode; account: AccountChartControls
  flow?: VirtualNode; flowClosing?: boolean; flowLabel?: string
}) {
  const [open, setOpen] = useState(false)
  const [branchClosing, setBranchClosing] = useState(false)
  const [controlsOpen, setControlsOpen] = useState(false)
  const branchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (branchTimer.current !== null) clearTimeout(branchTimer.current)
    }
  }, [])

  const flowActive = !!flow
  const flowShowing = flowActive && !flowClosing

  useEffect(() => {
    if (!flowActive) return
    try {
      if (branchTimer.current !== null) { clearTimeout(branchTimer.current); branchTimer.current = null }
      setControlsOpen(false)
      setBranchClosing(false)
      setOpen(false)
    } catch (error) { console.warn("收起来源账号按钮失败", error) }
  }, [flowActive])

  const expanded = open && !!items.length && !flowActive
  const branchShowing = expanded && !branchClosing
  const desiredBranchHeight = (items.length + 1) * accountRowHeight
  const height = expanded ? Math.min(Math.max(maxHeight, 220), desiredBranchHeight) : treeHeight

  const showBranch = (next: boolean) => {
    if (branchTimer.current !== null) { clearTimeout(branchTimer.current); branchTimer.current = null }
    if (next) {
      setBranchClosing(false)
      switchAccountRow(() => {
        setControlsOpen(false)
        setOpen(true)
      }, Animation.spring({ duration: 0.32, bounce: 0.14 }))
      return
    }
    if (!expanded || branchClosing) return
    setBranchClosing(true)
    branchTimer.current = setTimeout(() => {
      branchTimer.current = null
      if (!mounted.current) return
      switchAccountRow(() => {
        setBranchClosing(false)
        setOpen(false)
      }, Animation.easeOut(0.2))
    }, branchCloseDurationMs)
  }
  const close = () => showBranch(false)

  const { busy, notice, cloudSync, rotation } = actions
  const fixed = items.find(item => item.uid === actions.fixedUid)
  const fixedMode = !rotation && !!fixed
  const fixedName = fixed ? (fixed.nickname.trim() || fixed.uid) : ""
  const controlsVisible = controlsOpen || flowShowing
  // Keep provider ink color alive during flowClosing so the retracting header curve keeps its green/blue color!
  const activeInk: DynamicShapeStyle = account.activeProvider ? accountPlatforms[account.activeProvider].ink : accountPlatforms[provider].ink
  const stemFill: DynamicShapeStyle = flowShowing ? activeInk : modelPalette.edge
  const rightConnectorTone: DynamicShapeStyle = branchShowing || fixedMode ? modelPalette.accent : modelPalette.edge

  const countText = count > 0 ? (pricingSummary ? `共 ${count} · ${pricingSummary}` : `共 ${count} 个模型`) : ""
  const status = notice?.text ?? (flowShowing
    ? (flowLabel ?? "账户")
    : fixedMode
      ? (count > 0 ? `${count} · 固定 ${fixedName}` : `固定 ${fixedName}`)
      : countText)

  const activateCenter = () => {
    if (flowActive) {
      if (!flowClosing && account.activeProvider) account.toggleAccount(account.activeProvider)
      return
    }
    if (expanded) close()
    switchAccountRow(() => setControlsOpen(current => !current), Animation.spring({ duration: 0.34, bounce: 0.16 }))
  }

  const capsuleControls: AccountChartControls = {
    ...account,
    activeProvider: flowClosing ? undefined : account.activeProvider,
  }

  return <VStack spacing={0} frame={{ minWidth: 0, maxWidth: "infinity" }}>
    {/* Single minimalist header: non-overlapping ZStack so every capsule & center mark has clean hit-testing */}
    <ZStack alignment="top" frame={{ minWidth: 0, maxWidth: "infinity", minHeight: headerHeight, maxHeight: headerHeight }}
      contentShape="rect" simultaneousGesture={!flowActive && !expanded && !count && items.length ? swipeGesture : undefined}>

      {/* Layer 1: Curved connector lines (purely visual, never intercept touches) */}
      <PathShape stroke={{ shapeStyle: rightConnectorTone, strokeStyle: { lineWidth: branchShowing ? 1.25 : 1, lineCap: "round" } }}
        animation={{ animation: Animation.easeOut(0.22), value: branchShowing || fixedMode }}
        allowsHitTesting={false} accessibilityHidden draw={(path, size) => {
          const start = size.width / 2, end = size.width - controlsWidth
          const reach = Math.max(0, (end - start) / 2)
          path.move({ x: start, y: sourceCenter }).addLine({ x: end - reach, y: sourceCenter })
          path.addCurve({ x: end, y: capsuleCenter }, { x: end - 4, y: sourceCenter }, { x: end - reach + 4, y: capsuleCenter })
        }} />
      <PathShape stroke={{ shapeStyle: activeInk, strokeStyle: { lineWidth: flowShowing ? 1.25 : 1.05, lineCap: "round" } }}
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
        <Rectangle fill={(!!count || flowShowing) && !branchShowing ? stemFill : "clear"}
          frame={{ width: flowShowing ? 1.25 : 1, height: 6 }}
          opacity={flowShowing ? 0.85 : 1}
          scaleEffect={{ x: 1, y: (!!count || flowShowing) && !branchShowing ? 1 : 0, anchor: "top" }}
          animation={{ animation: Animation.easeOut(0.2), value: (!!count || flowShowing) && !branchShowing }}
          accessibilityHidden />
      </VStack>

      {/* Vertical drop-stem growing cleanly from the Rotation button into AccountBranch */}
      <HStack spacing={0} frame={{ minWidth: 0, maxWidth: "infinity", minHeight: headerHeight, maxHeight: headerHeight, alignment: "topTrailing" }}
        allowsHitTesting={false} accessibilityHidden>
        <Rectangle fill="clear" frame={{ minWidth: 0, maxWidth: "infinity", height: 1 }} />
        <Rectangle fill={modelPalette.edge}
          frame={{ width: 1, height: Math.max(0, headerHeight - capsuleTop - target) }}
          padding={{ top: capsuleTop + target, trailing: branchInset - 0.5 }}
          opacity={branchShowing ? 1 : 0}
          scaleEffect={{ x: 1, y: branchShowing ? 1 : 0, anchor: "top" }}
          animation={{ animation: branchShowing ? branchStemOpen : branchStemClose, value: branchShowing }} />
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
          <AccountChartCapsule controls={capsuleControls} />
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
            hint={flowActive ? "返回模型图后可选择账号轮询" : branchShowing ? "收起账号列表" : "展开选择自动轮询或固定账号"}
            disabled={busy || !items.length || flowActive} feedbackScale={0.9}
            action={() => showBranch(!branchShowing)}>
            <ZStack frame={tapSize} contentShape="rect" accessibilityHidden>
              <Circle fill={branchShowing ? palette.blueWashStrong : palette.well} frame={{ width: 32, height: 32 }}
                opacity={branchShowing ? 0.9 : fixedMode ? 0.6 : 0}
                scaleEffect={branchShowing || fixedMode ? 1 : 0.56}
                animation={{ animation: Animation.spring({ duration: 0.34, bounce: 0.24 }), value: branchShowing || fixedMode }} />
              <RotationMark active={!flowActive && !!items.length && (rotation || branchShowing)} size={22} />
            </ZStack>
          </PressButton>
        </HStack>
      </HStack>

      {/* Layer 4: Compact centered SourceMark button (only 48x38, sits cleanly below title and between both capsules) */}
      <VStack spacing={0} padding={{ top: 16 }} fixedSize>
        <PressButton title={flowShowing ? "返回模型图" : "账号设置"} value={controlsVisible ? "已展开" : "已收起"}
          hint={flowShowing ? "收起登录与账号管理" : controlsVisible ? "收起来源账号按钮" : "展开来源账号按钮"}
          feedbackScale={0.9} action={activateCenter}>
          <ZStack frame={{ width: 48, height: 38 }} contentShape="circle" accessibilityHidden>
            <SourceMark image={image} active={controlsVisible} flowActive={flowShowing} brand={brand}
              activeProvider={flowShowing ? account.activeProvider : undefined} />
          </ZStack>
        </PressButton>
      </VStack>
    </ZStack>

    {/* Body: outer ZStack keeps hit-testing enabled whenever !flowActive so AccountBranch is 100% clickable! */}
    <ZStack alignment="topLeading" frame={{ minWidth: 0, maxWidth: "infinity", alignment: "topLeading" }}>
      {height > 0 && <ZStack alignment="topTrailing"
        frame={{ minWidth: 0, maxWidth: "infinity", minHeight: height, maxHeight: height, alignment: "topTrailing" }}
        clipShape={{ type: "rect", cornerRadius: 0 }}
        opacity={flowActive ? 0 : 1}
        animation={{ animation: Animation.easeOut(0.22), value: flowActive }}
        allowsHitTesting={!flowActive} accessibilityHidden={flowActive}>
        {/* Keep the chart mounted so reopening its account branch restores scroll position. */}
        <VStack spacing={0}
          frame={{ minWidth: 0, maxWidth: "infinity", minHeight: height, maxHeight: height, alignment: "top" }}
          opacity={branchShowing ? 0 : 1}
          scaleEffect={branchShowing ? 0.97 : 1}
          animation={{ animation: Animation.easeOut(0.2), value: branchShowing }}
          allowsHitTesting={!expanded} accessibilityHidden={expanded}>
          {children}
        </VStack>
        {expanded && <AccountBranch items={items} provider={provider} actions={actions} height={height} closing={branchClosing} close={close} />}
      </ZStack>}
      {!!flow && <VStack key="account-inline-flow" spacing={0} padding={{ top: 0 }}
        frame={{ minWidth: 0, maxWidth: "infinity", alignment: "topLeading" }}>
        {flow}
      </VStack>}
    </ZStack>
  </VStack>
}
