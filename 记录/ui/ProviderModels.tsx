import { Circle, HStack, Image, PathShape, Rectangle, RoundedRectangle, Script, ScrollView, Text, VStack, ZStack, useEffect, useMemo, useState, type DragGesture, type DynamicShapeStyle, type VirtualNode } from "scripting"
import { accounts, modelCatalog, subscribeStore, todayInChina, type Account, type ModelEntry } from "../local/store"
import type { AccountChartControls } from "./AccountChartCapsule"
import { accountPlatforms, PlatformMark } from "./AccountMenuRow"
import { PressButton } from "./ActionControls"
import { modelPalette, nativeGlass, palette } from "./DashboardTheme"
import { brandImage, brandInitials } from "./modelUsageVisuals"
import { ModelTreePanel } from "./ModelTreePanel"
import type { ModelActions } from "./Sync"
import { eligibleProviderAccounts, providerViewportHeight, providerModelEntries, providerModelLayout,
  providerTreeColumnGap, providerTreeLead, providerTreeRowHeight as rowHeight, type ModelProvider, type ProviderModel } from "./providerModelLayout"

export type ProviderModelsProps = {
  provider: ModelProvider; items: Account[]; demoCatalog?: ModelEntry[]; uid?: string; swipeGesture: DragGesture
  actions: ModelActions; account: AccountChartControls; flow?: VirtualNode; flowLabel?: string; visible?: boolean
}

const modelTones = [modelPalette.account, modelPalette.mint, modelPalette.apricot, modelPalette.pink]
const logoSize = { width: 17, height: 17 }
const badgeRadius = 8
const badgeShape = { type: "rect" as const, cornerRadius: badgeRadius }
const emptyStateHeight = 76

function ModelNodeIcon({ model }: { model: ProviderModel }) {
  const image = useMemo(() => {
    try { return brandImage(model.id, model.name) } catch { return null }
  }, [model.id, model.name])
  return image ? <Image image={image} renderingMode="original" resizable scaleToFit interpolation="high" antialiased
    frame={logoSize} background={palette.logoPaper} clipShape={{ type: "rect", cornerRadius: 4.5 }} accessibilityHidden /> :
    <Text font={8} fontWeight="semibold" foregroundStyle={modelPalette.ink.light} frame={logoSize}
      background={palette.logoPaper} clipShape={{ type: "rect", cornerRadius: 4.5 }} accessibilityHidden>{brandInitials(model.name)}</Text>
}

function ModelBadge({ model, tone, matched, dimmed, accentInk }: {
  model: ProviderModel; tone: number; matched: boolean; dimmed: boolean; accentInk: DynamicShapeStyle
}) {
  const routeUids = new Set(model.routes.flatMap(route => route.uids))
  const accountCount = routeUids.size
  return <HStack key={`provider-node-${model.key}`} spacing={6} padding={{ horizontal: 6, vertical: 3.5 }}
    frame={{ minWidth: 0, maxWidth: "infinity", minHeight: rowHeight - 6, maxHeight: rowHeight - 6, alignment: "leading" }}
    background={{ style: matched ? palette.glassElevated : modelTones[tone], shape: badgeShape }}
    overlay={<RoundedRectangle cornerRadius={badgeRadius}
      stroke={{ shapeStyle: matched ? accentInk : palette.glassRim, strokeStyle: { lineWidth: matched ? 0.95 : 0.6 } }}
      opacity={matched ? 0.6 : 0.8} allowsHitTesting={false} accessibilityHidden />}
    opacity={dimmed ? 0.42 : 1}
    animation={{ animation: Animation.easeOut(0.18), value: dimmed }}
    accessibilityElement="combine" accessibilityLabel={`${model.name}，${model.routes.map(route => route.key).join("，")}`}>
    <ModelNodeIcon model={model} />
    <Text font={10.5} fontWeight="medium" foregroundStyle={modelPalette.ink} lineLimit={1} minScaleFactor={0.75} truncationMode="tail"
      frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }}>{model.name}</Text>
    {accountCount > 1 && <Text font={8.5} fontWeight="semibold" monospacedDigit foregroundStyle={modelPalette.muted}
      padding={{ horizontal: 4, vertical: 1 }} background={{ style: palette.well, shape: "capsule" }} fixedSize>
      {`×${accountCount}`}
    </Text>}
  </HStack>
}

function ModelBranch({ model, tone, last, column, row, columnCount, revealed, matched, dimmed, lineTone }: {
  model: ProviderModel; tone: number; last: boolean; column: number; row: number; columnCount: number
  revealed: boolean; matched: boolean; dimmed: boolean; lineTone: DynamicShapeStyle
}) {
  const lineDelay = 0.08 + column * 0.06 + Math.min(row, 8) * 0.036
  const badgeIndex = row * columnCount + column
  const badgeDelay = 0.16 + Math.min(badgeIndex, 16) * 0.034
  const stroke = {
    shapeStyle: matched ? lineTone : modelPalette.edge,
    strokeStyle: { lineWidth: matched ? 1.15 : 1, lineCap: "round" as const, lineJoin: "round" as const },
  }
  return <HStack key={`provider-row-${model.key}`} spacing={0} alignment="center"
    frame={{ minWidth: 0, maxWidth: "infinity", minHeight: rowHeight, maxHeight: rowHeight, alignment: "leading" }}>
    <ZStack alignment="topLeading" frame={{ width: 11, height: rowHeight }}
      accessibilityHidden allowsHitTesting={false}>
      <PathShape stroke={stroke} frame={{ width: 11, height: rowHeight }}
        opacity={dimmed ? 0.35 : 0.86}
        trim={{ from: 0, to: revealed ? 1 : 0 }}
        animation={{ animation: Animation.easeOut(0.24).delay(lineDelay), value: revealed }}
        draw={(path, size) => {
          const x = 1.2, mid = size.height / 2, r = 5
          if (!last) {
            path.move({ x, y: 0 }).addLine({ x, y: size.height })
            path.move({ x, y: Math.max(0, mid - r) })
            path.addQuadCurve({ x: size.width - 1.5, y: mid }, { x, y: mid })
          } else {
            path.move({ x, y: 0 }).addLine({ x, y: Math.max(0, mid - r) })
            path.addQuadCurve({ x: size.width - 1.5, y: mid }, { x, y: mid })
          }
        }} />
      <Circle fill={matched ? lineTone : modelPalette.edge}
        frame={{ width: matched ? 4.5 : 3.5, height: matched ? 4.5 : 3.5 }}
        position={{ x: 9.5, y: rowHeight / 2 }}
        opacity={revealed ? (dimmed ? 0.35 : 0.9) : 0} scaleEffect={revealed ? 1 : 0.2}
        animation={{ animation: Animation.spring({ duration: 0.32, bounce: 0.32 }).delay(lineDelay + 0.06), value: revealed }} />
    </ZStack>
    <VStack spacing={0} frame={{ minWidth: 0, maxWidth: "infinity", minHeight: rowHeight, maxHeight: rowHeight, alignment: "center" }}
      opacity={revealed ? 1 : 0}
      scaleEffect={revealed ? 1 : 0.88}
      offset={{ x: revealed ? 0 : -5, y: revealed ? 0 : 2 }}
      animation={{ animation: Animation.spring({ duration: 0.42, bounce: 0.24 }).delay(badgeDelay), value: revealed }}>
      <ModelBadge model={model} tone={tone} matched={matched} dimmed={dimmed} accentInk={lineTone} />
    </VStack>
  </HStack>
}

function EmptyModelState({ provider, hasProviderAccounts, account }: {
  provider: ModelProvider; hasProviderAccounts: boolean; account: AccountChartControls
}) {
  const meta = accountPlatforms[provider]
  const canOpen = !account.isDisabled(provider)
  const content = <HStack spacing={10} padding={{ horizontal: 12, vertical: 10 }}
    frame={{ minWidth: 0, maxWidth: "infinity", minHeight: emptyStateHeight - 10, alignment: "leading" }}
    contentShape="rect"
    background={{ style: palette.glassFill, shape: { type: "rect", cornerRadius: 12 } }}
    {...nativeGlass({ type: "rect", cornerRadius: 12 })}
    overlay={<RoundedRectangle cornerRadius={12} stroke={{ shapeStyle: palette.glassRim, strokeStyle: { lineWidth: 0.7 } }}
      allowsHitTesting={false} accessibilityHidden />}>
    <ZStack frame={{ width: 30, height: 30 }}
      background={{ style: provider === "raccoon" ? palette.blueWashStrong : palette.greenWash, shape: "circle" }}
      accessibilityHidden>
      <PlatformMark provider={provider} size={18} />
    </ZStack>
    <VStack alignment="leading" spacing={2} frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }}>
      <Text font={12} fontWeight="semibold" foregroundStyle={modelPalette.ink} lineLimit={1}>
        {hasProviderAccounts ? `${meta.name} 模型列表待同步` : `轻点添加 ${meta.name} 账号`}
      </Text>
      <Text font={10.5} foregroundStyle={modelPalette.muted} lineLimit={1}>
        {hasProviderAccounts ? "下拉首页刷新余额与模型目录" : "也可轻点上方图标展开账号管理"}
      </Text>
    </VStack>
    {!hasProviderAccounts && canOpen && <Image systemName="chevron.right" font={10.5} fontWeight="semibold"
      foregroundStyle={meta.ink} accessibilityHidden />}
  </HStack>

  if (!hasProviderAccounts && canOpen) {
    return <PressButton title={`添加 ${meta.name} 账号`} feedbackScale={0.98}
      action={() => account.toggleAccount(provider)}>{content}</PressButton>
  }
  return content
}

export function ProviderModels({ provider, items, demoCatalog, uid, swipeGesture, actions, account, flow, flowLabel, visible = true }: ProviderModelsProps) {
  const [, refresh] = useState(0), [spreadOffset, setSpreadOffset] = useState(0), [revealed, setRevealed] = useState(false)
  useEffect(() => {
    if (!demoCatalog) return subscribeStore(() => refresh(value => value + 1))
  }, [demoCatalog])
  const image = useMemo(() => {
    try { return UIImage.fromFile(`${Script.directory}/assets/${provider === "raccoon" ? "raccoon-login.png" : "add-account.jpeg"}`) }
    catch { return null }
  }, [provider])
  const brand = accountPlatforms[provider].name
  const lineTone = accountPlatforms[provider].ink
  let models: ProviderModel[] = []
  try {
    const scope = demoCatalog ? items : eligibleProviderAccounts(items, accounts())
    models = providerModelEntries(provider, demoCatalog ?? modelCatalog(), scope, uid)
  } catch (error) { console.warn("读取模型图数据失败", error) }
  const plot = providerModelLayout(models, spreadOffset)
  const hasModels = models.length > 0
  const hasProviderAccounts = (account.accountCount?.(provider) ?? 0) > 0
  const activeFixedUid = !actions.rotation && actions.fixedUid ? actions.fixedUid : ""

  useEffect(() => {
    if (!visible || !hasModels) {
      const reset = setTimeout(() => {
        try { setRevealed(false) } catch (error) { console.warn("重置模型图开场动画失败", error) }
      }, visible ? 0 : 200)
      return () => clearTimeout(reset)
    }
    try { setRevealed(false) } catch (error) { console.warn("重置模型图开场动画失败", error) }
    const start = setTimeout(() => {
      const update = () => {
        try { setRevealed(true) } catch (error) { console.warn("显示模型图失败", error) }
      }
      try { void withAnimation(Animation.easeOut(0.01), update).catch(update) }
      catch (error) { console.warn("播放模型图开场动画失败", error); update() }
    }, 60)
    return () => clearTimeout(start)
  }, [visible, hasModels, provider])

  const maxHeight = providerViewportHeight(todayInChina())
  const contentHeight = plot.rows ? 1 + providerTreeLead + plot.rows * plot.rowHeight + 2 : emptyStateHeight
  const viewportHeight = Math.min(contentHeight, maxHeight)
  const overflowing = hasModels && contentHeight > maxHeight
  const spreadNext = () => {
    if (models.length < 3) return
    const next = (plot.offset + 1) % models.length, update = () => setSpreadOffset(next)
    try { void withAnimation(Animation.easeOut(0.42), update).catch(update) }
    catch { update() }
  }

  return <ModelTreePanel count={models.length} provider={provider} brand={brand} image={image}
    items={items} actions={actions} height={viewportHeight} maxHeight={maxHeight} swipeGesture={swipeGesture}
    account={account} flow={flow} flowLabel={flowLabel}>
    {hasModels ? <ScrollView key="provider-model-window" axes="vertical"
      frame={{ minWidth: 0, maxWidth: "infinity", minHeight: viewportHeight, maxHeight: viewportHeight }}
      contentShape="rect" simultaneousGesture={swipeGesture}
      scrollBounceBehavior="basedOnSize" scrollIndicator={overflowing ? "visible" : "hidden"}
      accessibilityLabel={`${brand}模型图`}
      accessibilityHint={overflowing ? "左右滑动切换来源，上下滑动查看模型" : "左右滑动切换来源"}>
      <VStack key="provider-full-tree" spacing={0} frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }}
        contentShape="rect" onTapGesture={spreadNext} accessibilityLabel={`${brand}全部模型关系图`}>
        <HStack key="provider-root-rail" spacing={0} frame={{ minWidth: 0, maxWidth: "infinity", minHeight: 1.1, maxHeight: 1.1 }}
          accessibilityHidden allowsHitTesting={false}>
          {plot.columns.length === 1 ? <>
            <Rectangle fill={modelPalette.edge} opacity={revealed ? 0.9 : 0}
              frame={{ minWidth: 0, maxWidth: "infinity", minHeight: 1.1, maxHeight: 1.1 }}
              scaleEffect={{ x: revealed ? 1 : 0, y: 1, anchor: "leading" }}
              animation={{ animation: Animation.easeOut(0.32), value: revealed }} />
            <Rectangle fill="clear" frame={{ minWidth: 0, maxWidth: "infinity", minHeight: 1.1, maxHeight: 1.1 }} />
          </> : plot.columns.flatMap((_, index) => [
            index > 0 && <Rectangle key={`provider-rail-gap-${index}`} fill={modelPalette.edge}
              frame={{ width: providerTreeColumnGap, height: 1.1 }}
              opacity={revealed ? 0.9 : 0}
              animation={{ animation: Animation.easeOut(0.2).delay(index * 0.07), value: revealed }} />,
            <Rectangle key={`provider-rail-column-${index}`} fill={index === plot.columns.length - 1 ? "clear" : modelPalette.edge}
              frame={{ minWidth: 0, maxWidth: "infinity", minHeight: 1.1, maxHeight: 1.1 }}
              opacity={revealed ? 0.9 : 0}
              scaleEffect={{ x: revealed ? 1 : 0, y: 1, anchor: "leading" }}
              animation={{ animation: Animation.easeOut(0.32).delay(index * 0.07), value: revealed }} />,
          ])}
        </HStack>
        <HStack key="provider-full-columns" spacing={providerTreeColumnGap} alignment="top"
          frame={{ minWidth: 0, maxWidth: "infinity", alignment: "topLeading" }}>
          {plot.columns.map((column, index) => <VStack key={`provider-column-${index}`} spacing={0} alignment="leading"
            frame={{ minWidth: 0, maxWidth: "infinity", alignment: "topLeading" }}>
            <Rectangle fill={modelPalette.edge} opacity={revealed ? 0.9 : 0} frame={{ width: 1.1, height: providerTreeLead }}
              padding={{ leading: 0.65 }}
              scaleEffect={{ x: 1, y: revealed ? 1 : 0, anchor: "top" }}
              animation={{ animation: Animation.easeOut(0.22).delay(0.06 + index * 0.07), value: revealed }}
              accessibilityHidden allowsHitTesting={false} />
            {column.map((node, row) => {
              const allUids = node.model.routes.flatMap(route => route.uids)
              const matched = !!activeFixedUid && allUids.includes(activeFixedUid)
              const dimmed = !!activeFixedUid && !matched
              return <ModelBranch key={`provider-row-${node.key}`} model={node.model} tone={node.tone}
                last={row === column.length - 1} column={index} row={row} columnCount={plot.columns.length}
                revealed={revealed} matched={matched} dimmed={dimmed} lineTone={lineTone} />
            })}
          </VStack>)}
        </HStack>
      </VStack>
    </ScrollView> : <VStack spacing={0} padding={{ top: 4 }}
      frame={{ minWidth: 0, maxWidth: "infinity", minHeight: viewportHeight, maxHeight: viewportHeight, alignment: "center" }}
      contentShape="rect" simultaneousGesture={swipeGesture}>
      <EmptyModelState provider={provider} hasProviderAccounts={hasProviderAccounts} account={account} />
    </VStack>}
  </ModelTreePanel>
}
