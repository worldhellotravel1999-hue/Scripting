import { Capsule, Circle, HStack, Image, PathShape, Rectangle, RoundedRectangle, Script, ScrollView, Text, VStack, ZStack, useEffect, useMemo, useState, type DragGesture, type DynamicShapeStyle, type VirtualNode } from "scripting"
import { priceLabel, type Price } from "../local/modelPricing"
import { accounts, modelCatalog, subscribeStore, todayInChina, type Account, type ModelEntry } from "../local/store"
import type { AccountChartControls } from "./AccountChartCapsule"
import { switchAccountRow } from "./AccountGraph"
import { accountPlatforms, PlatformMark } from "./AccountMenuRow"
import { PressButton } from "./ActionControls"
import { modelPalette, nativeGlass, palette } from "./DashboardTheme"
import { foregroundInterval } from "./foregroundInterval"
import { brandImage, brandInitials } from "./modelUsageVisuals"
import { ModelTreePanel } from "./ModelTreePanel"
import type { ModelActions } from "./Sync"
import {
  eligibleProviderAccounts, filterAndSortProviderModels, providerModelEntries, providerModelLayout,
  providerTreeColumnGap, providerTreeLead, providerTreeRowHeight as rowHeight, providerViewportHeight,
  type ModelFilterMode, type ModelProvider, type ProviderModel,
} from "./providerModelLayout"

export type ProviderModelsProps = {
  provider: ModelProvider; items: Account[]; demoCatalog?: ModelEntry[]; uid?: string; swipeGesture: DragGesture
  actions: ModelActions; account: AccountChartControls; flow?: VirtualNode; flowClosing?: boolean; flowLabel?: string; visible?: boolean
}

const modelTones = [modelPalette.account, modelPalette.mint, modelPalette.apricot, modelPalette.pink]
const logoSize = { width: 17, height: 17 }
const badgeRadius = 8
const badgeShape = { type: "rect" as const, cornerRadius: badgeRadius }
const emptyStateHeight = 76
const filterBarHeight = 26

const priceTones = {
  limited: {
    fill: { light: "rgba(248,232,204,0.92)", dark: "rgba(116,74,26,0.44)" } as DynamicShapeStyle,
    ink: { light: "#964806", dark: "#FFC47C" } as DynamicShapeStyle,
    rim: { light: "rgba(180,114,52,0.34)", dark: "rgba(255,196,124,0.32)" } as DynamicShapeStyle,
  },
  free: {
    fill: { light: "rgba(214,240,223,0.92)", dark: "rgba(34,94,64,0.46)" } as DynamicShapeStyle,
    ink: { light: "#136C46", dark: "#82E3B3" } as DynamicShapeStyle,
    rim: { light: "rgba(19,108,70,0.28)", dark: "rgba(130,227,179,0.30)" } as DynamicShapeStyle,
  },
  discount: {
    fill: palette.blueWashStrong,
    ink: palette.blue,
    rim: palette.edgeStrong,
  },
  normal: {
    fill: palette.well,
    ink: modelPalette.muted,
    rim: palette.edge,
  },
  high: {
    fill: palette.orangeWash,
    ink: palette.orange,
    rim: palette.edgeStrong,
  },
}

function priceStyleOf(price: Price) {
  if (price.limited) return priceTones.limited
  if (price.rate === 0) return priceTones.free
  if (price.rate < 1 || (price.base != null && price.rate < price.base)) return priceTones.discount
  if (price.rate > 1) return priceTones.high
  return priceTones.normal
}

function ModelPricePill({ price }: { price: Price }) {
  const tone = priceStyleOf(price)
  const label = priceLabel(price)
  return <HStack spacing={2} padding={{ horizontal: 4.5, vertical: 1.5 }} fixedSize
    background={{ style: tone.fill, shape: "capsule" }}
    overlay={<Capsule stroke={{ shapeStyle: tone.rim, strokeStyle: { lineWidth: 0.55 } }}
      allowsHitTesting={false} accessibilityHidden />}>
    <Text font={8} fontWeight="semibold" monospacedDigit foregroundStyle={tone.ink} lineLimit={1}>
      {label}
    </Text>
  </HStack>
}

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
  const price = model.price
  const isFreeHighlight = Boolean(price && (price.limited || price.rate === 0))
  const borderStyle = matched ? accentInk : price?.limited ? priceTones.limited.rim : isFreeHighlight ? priceTones.free.rim : palette.glassRim
  const ariaPrice = price ? `，${priceLabel(price)}` : ""

  return <HStack key={`provider-node-${model.key}`} spacing={5} padding={{ horizontal: 6, vertical: 3.5 }}
    frame={{ minWidth: 0, maxWidth: "infinity", minHeight: rowHeight - 6, maxHeight: rowHeight - 6, alignment: "leading" }}
    accessibilityElement="combine" accessibilityLabel={`${model.name}${ariaPrice}`}
    background={{ style: matched ? palette.glassElevated : modelTones[tone], shape: badgeShape }}
    overlay={<RoundedRectangle cornerRadius={badgeRadius}
      stroke={{ shapeStyle: borderStyle, strokeStyle: { lineWidth: matched ? 0.95 : isFreeHighlight ? 0.75 : 0.6 } }}
      opacity={matched ? 0.68 : 0.86} allowsHitTesting={false} accessibilityHidden />}
    opacity={dimmed ? 0.42 : 1}
    animation={{ animation: Animation.easeOut(0.18), value: dimmed }}>
    <ModelNodeIcon model={model} />
    <Text font={10.5} fontWeight="medium" foregroundStyle={modelPalette.ink} lineLimit={1} minScaleFactor={0.72} allowsTightening truncationMode="tail"
      frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }}>{model.name}</Text>
    {price ? <ModelPricePill price={price} />
      : accountCount > 1 && <Text font={8} fontWeight="semibold" monospacedDigit foregroundStyle={modelPalette.muted}
        padding={{ horizontal: 4, vertical: 1 }} background={{ style: palette.well, shape: "capsule" }} fixedSize>
        {`${accountCount}号`}
      </Text>}
  </HStack>
}

function ModelBranch({ model, tone, last, column, row, columnCount, revealed, matched, dimmed, lineTone }: {
  model: ProviderModel; tone: number; last: boolean; column: number; row: number; columnCount: number
  revealed: boolean; matched: boolean; dimmed: boolean; lineTone: DynamicShapeStyle
}) {
  const lineDelay = 0.06 + column * 0.05 + Math.min(row, 8) * 0.032
  const badgeIndex = row * columnCount + column
  const badgeDelay = 0.13 + Math.min(badgeIndex, 16) * 0.03
  const freeHighlight = Boolean(model.price && (model.price.limited || model.price.rate === 0))
  const activeStrokeColor: DynamicShapeStyle = matched ? lineTone
    : model.price?.limited ? priceTones.limited.ink
    : freeHighlight ? priceTones.free.ink
    : modelPalette.edge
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
      <Circle fill={activeStrokeColor}
        frame={{ width: matched || freeHighlight ? 4.5 : 3.5, height: matched || freeHighlight ? 4.5 : 3.5 }}
        position={{ x: 9.5, y: rowHeight / 2 }}
        opacity={revealed ? (dimmed ? 0.35 : 0.92) : 0} scaleEffect={revealed ? 1 : 0.2}
        animation={{ animation: Animation.spring({ duration: 0.32, bounce: 0.32 }).delay(lineDelay + 0.06), value: revealed }} />
    </ZStack>
    <VStack spacing={0} frame={{ minWidth: 0, maxWidth: "infinity", minHeight: rowHeight, maxHeight: rowHeight, alignment: "center" }}
      opacity={revealed ? 1 : 0}
      scaleEffect={revealed ? 1 : 0.88}
      offset={{ x: revealed ? 0 : -5, y: revealed ? 0 : 2 }}
      animation={{ animation: Animation.spring({ duration: 0.4, bounce: 0.22 }).delay(badgeDelay), value: revealed }}>
      <ModelBadge model={model} tone={tone} matched={matched} dimmed={dimmed} accentInk={lineTone} />
    </VStack>
  </HStack>
}

const filterOptions: ReadonlyArray<{ mode: ModelFilterMode; label: string }> = [
  { mode: "freeFirst", label: "免费优先" },
  { mode: "rateAsc", label: "倍率升序" },
  { mode: "freeOnly", label: "免费模型" },
  { mode: "all", label: "默认顺序" },
]

function ModelPricingFilterBar({ mode, revealed, onChange }: {
  mode: ModelFilterMode; revealed: boolean; onChange: (next: ModelFilterMode) => void
}) {
  return <HStack spacing={4} padding={{ horizontal: 3, vertical: 2.5 }}
    frame={{ minWidth: 0, maxWidth: "infinity", minHeight: filterBarHeight, maxHeight: filterBarHeight }}
    background={{ style: palette.band, shape: "capsule" }}
    overlay={<Capsule stroke={{ shapeStyle: palette.glassRim, strokeStyle: { lineWidth: 0.6 } }}
      allowsHitTesting={false} accessibilityHidden />}
    opacity={revealed ? 1 : 0}
    scaleEffect={revealed ? 1 : 0.96}
    animation={{ animation: Animation.easeOut(0.22), value: revealed }}>
    {filterOptions.map(option => {
      const selected = mode === option.mode
      const text = option.label
      return <PressButton key={option.mode} title={option.label} value={selected ? "已选中" : undefined}
        feedbackScale={0.95} action={() => onChange(option.mode)}>
        <HStack spacing={3} padding={{ horizontal: 7, vertical: 2.5 }}
          frame={{ minWidth: 0, maxWidth: "infinity", minHeight: filterBarHeight - 5 }}
          contentShape="capsule"
          background={selected ? { style: palette.glassElevated, shape: "capsule" } : undefined}
          overlay={selected ? <Capsule stroke={{ shapeStyle: palette.glassRim, strokeStyle: { lineWidth: 0.65 } }}
            allowsHitTesting={false} accessibilityHidden /> : undefined}>
          <Text font={9.5} fontWeight={selected ? "semibold" : "medium"} monospacedDigit
            foregroundStyle={selected ? (option.mode === "freeOnly" ? priceTones.free.ink : modelPalette.ink) : modelPalette.muted}
            lineLimit={1} minScaleFactor={0.8}>
            {text}
          </Text>
        </HStack>
      </PressButton>
    })}
  </HStack>
}

function EmptyModelState({ provider, hasProviderAccounts, account, filteredEmpty, onResetFilter }: {
  provider: ModelProvider; hasProviderAccounts: boolean; account: AccountChartControls
  filteredEmpty?: boolean; onResetFilter?: () => void
}) {
  const meta = accountPlatforms[provider]
  if (filteredEmpty && onResetFilter) {
    return <PressButton title="查看全部模型" feedbackScale={0.98} action={onResetFilter}>
      <HStack spacing={10} padding={{ horizontal: 12, vertical: 10 }}
        frame={{ minWidth: 0, maxWidth: "infinity", minHeight: emptyStateHeight - 14, alignment: "leading" }}
        contentShape="rect"
        background={{ style: palette.glassFill, shape: { type: "rect", cornerRadius: 12 } }}
        {...nativeGlass({ type: "rect", cornerRadius: 12 })}
        overlay={<RoundedRectangle cornerRadius={12} stroke={{ shapeStyle: palette.glassRim, strokeStyle: { lineWidth: 0.7 } }}
          allowsHitTesting={false} accessibilityHidden />}>
        <ZStack frame={{ width: 28, height: 28 }} background={{ style: palette.greenWash, shape: "circle" }} accessibilityHidden>
          <Image systemName="sparkles" font={13} foregroundStyle={palette.green} />
        </ZStack>
        <VStack alignment="leading" spacing={2} frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }}>
          <Text font={11.5} fontWeight="semibold" foregroundStyle={modelPalette.ink} lineLimit={1}>
            当前暂无免费或限时免费模型
          </Text>
          <Text font={10} foregroundStyle={modelPalette.muted} lineLimit={1}>
            轻点切回「免费优先」查看全部模型倍率
          </Text>
        </VStack>
      </HStack>
    </PressButton>
  }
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

export function ProviderModels({ provider, items, demoCatalog, uid, swipeGesture, actions, account, flow, flowClosing = false, flowLabel, visible = true }: ProviderModelsProps) {
  const [, refresh] = useState(0)
  const [clockTick, setClockTick] = useState(0)
  const [filterMode, setFilterMode] = useState<ModelFilterMode>("freeFirst")
  const [revealed, setRevealed] = useState(false)
  const flowActive = !!flow
  const chartVisible = visible && !flowActive

  useEffect(() => {
    if (!demoCatalog) return subscribeStore(() => refresh(value => value + 1))
  }, [demoCatalog])

  const image = useMemo(() => {
    try { return UIImage.fromFile(`${Script.directory}/assets/${provider === "raccoon" ? "raccoon-login.png" : "add-account.jpeg"}`) }
    catch { return null }
  }, [provider])
  const brand = accountPlatforms[provider].name
  const lineTone = accountPlatforms[provider].ink
  const activeFixedUid = !actions.rotation && actions.fixedUid ? actions.fixedUid : ""

  let allModels: ProviderModel[] = []
  try {
    const scope = demoCatalog ? items : eligibleProviderAccounts(items, accounts())
    allModels = providerModelEntries(provider, demoCatalog ?? modelCatalog(), scope, uid, Date.now(), activeFixedUid || undefined)
  } catch (error) { console.warn("读取模型图数据失败", error) }

  const hasPromotions = useMemo(
    () => allModels.some(item => Object.values(item.offers ?? {}).some(offer => offer.promotions?.length)),
    [allModels, clockTick],
  )
  useEffect(() => {
    if (!hasPromotions) return
    const tick = () => setClockTick(value => value + 1)
    const stop = foregroundInterval(tick, 30_000)
    const off = Script.onResume(tick)
    return () => { stop(); off() }
  }, [hasPromotions])

  const hasPricing = allModels.some(item => item.price !== undefined)
  const limitedCount = allModels.filter(item => item.price?.limited).length
  const freeCount = allModels.filter(item => item.price !== undefined && !item.price.limited && item.price.rate === 0).length
  const pricingSummary = useMemo(() => {
    const parts: string[] = []
    if (limitedCount > 0) parts.push(`${limitedCount} 限免`)
    if (freeCount > 0) parts.push(`${freeCount} 免费`)
    return parts.join(" · ")
  }, [limitedCount, freeCount])

  const effectiveMode: ModelFilterMode = hasPricing ? filterMode : "all"
  const models = filterAndSortProviderModels(allModels, effectiveMode)
  const plot = providerModelLayout(models, 0)
  const hasAnyCatalogModels = allModels.length > 0
  const hasModels = models.length > 0
  const hasProviderAccounts = (account.accountCount?.(provider) ?? 0) > 0

  // Re-run organic line-drawing reveal both on initial open AND whenever returning from login/account flow!
  useEffect(() => {
    if (!chartVisible) {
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
    }, 36)
    return () => clearTimeout(start)
  }, [chartVisible, hasAnyCatalogModels, provider])

  const changeFilter = (next: ModelFilterMode) => {
    if (next === filterMode) return
    switchAccountRow(() => setFilterMode(next), Animation.spring({ duration: 0.34, bounce: 0.14 }))
  }

  const maxHeight = providerViewportHeight(todayInChina())
  const filterExtra = hasPricing && hasAnyCatalogModels ? filterBarHeight + 5 : 0
  const treeHeight = plot.rows ? 1 + providerTreeLead + plot.rows * plot.rowHeight + 2 : emptyStateHeight
  const contentHeight = filterExtra + treeHeight
  const viewportHeight = Math.min(contentHeight, maxHeight)
  const scrollTreeHeight = Math.max(emptyStateHeight, viewportHeight - filterExtra)
  const overflowing = hasModels && treeHeight > scrollTreeHeight

  return <ModelTreePanel count={allModels.length} pricingSummary={pricingSummary} provider={provider} brand={brand} image={image}
    items={items} actions={actions} height={viewportHeight} maxHeight={maxHeight} swipeGesture={swipeGesture}
    account={account} flow={flow} flowClosing={flowClosing} flowLabel={flowLabel}>
    <VStack spacing={hasPricing && hasAnyCatalogModels ? 5 : 0} frame={{ minWidth: 0, maxWidth: "infinity", alignment: "topLeading" }}>
      {hasModels ? <ScrollView key="provider-model-window" axes="vertical"
        frame={{ minWidth: 0, maxWidth: "infinity", minHeight: scrollTreeHeight, maxHeight: scrollTreeHeight }}
        contentShape="rect" simultaneousGesture={swipeGesture}
        scrollBounceBehavior="basedOnSize" scrollIndicator={overflowing ? "visible" : "hidden"}
        accessibilityLabel={`${brand}模型图`}
        accessibilityHint={overflowing ? "左右滑动切换来源，上下滑动查看模型，轻点模型查看倍率详情" : "左右滑动切换来源，轻点模型查看倍率详情"}>
        <VStack key="provider-full-tree" spacing={0} frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }}
          accessibilityLabel={`${brand}全部模型关系图`}>
          <HStack key="provider-root-rail" spacing={0} frame={{ minWidth: 0, maxWidth: "infinity", minHeight: 1.1, maxHeight: 1.1 }}
            accessibilityHidden allowsHitTesting={false}>
            {plot.columns.length === 1 ? <>
              <Rectangle fill={modelPalette.edge} opacity={revealed ? 0.9 : 0}
                frame={{ minWidth: 0, maxWidth: "infinity", minHeight: 1.1, maxHeight: 1.1 }}
                scaleEffect={{ x: revealed ? 1 : 0, y: 1, anchor: "leading" }}
                animation={{ animation: Animation.easeOut(0.3), value: revealed }} />
              <Rectangle fill="clear" frame={{ minWidth: 0, maxWidth: "infinity", minHeight: 1.1, maxHeight: 1.1 }} />
            </> : plot.columns.flatMap((_, index) => [
              index > 0 && <Rectangle key={`provider-rail-gap-${index}`} fill={modelPalette.edge}
                frame={{ width: providerTreeColumnGap, height: 1.1 }}
                opacity={revealed ? 0.9 : 0}
                animation={{ animation: Animation.easeOut(0.2).delay(index * 0.06), value: revealed }} />,
              <Rectangle key={`provider-rail-column-${index}`} fill={index === plot.columns.length - 1 ? "clear" : modelPalette.edge}
                frame={{ minWidth: 0, maxWidth: "infinity", minHeight: 1.1, maxHeight: 1.1 }}
                opacity={revealed ? 0.9 : 0}
                scaleEffect={{ x: revealed ? 1 : 0, y: 1, anchor: "leading" }}
                animation={{ animation: Animation.easeOut(0.3).delay(index * 0.06), value: revealed }} />,
            ])}
          </HStack>
          <HStack key="provider-full-columns" spacing={providerTreeColumnGap} alignment="top"
            frame={{ minWidth: 0, maxWidth: "infinity", alignment: "topLeading" }}>
            {plot.columns.map((column, index) => <VStack key={`provider-column-${index}`} spacing={0} alignment="leading"
              frame={{ minWidth: 0, maxWidth: "infinity", alignment: "topLeading" }}>
              <Rectangle fill={modelPalette.edge} opacity={revealed ? 0.9 : 0} frame={{ width: 1.1, height: providerTreeLead }}
                padding={{ leading: 0.65 }}
                scaleEffect={{ x: 1, y: revealed ? 1 : 0, anchor: "top" }}
                animation={{ animation: Animation.easeOut(0.22).delay(0.05 + index * 0.06), value: revealed }}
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
        frame={{ minWidth: 0, maxWidth: "infinity", minHeight: scrollTreeHeight, maxHeight: scrollTreeHeight, alignment: "center" }}
        opacity={revealed ? 1 : 0}
        scaleEffect={revealed ? 1 : 0.95}
        offset={{ x: 0, y: revealed ? 0 : 4 }}
        animation={{ animation: Animation.spring({ duration: 0.36, bounce: 0.16 }), value: revealed }}
        contentShape="rect" simultaneousGesture={swipeGesture}>
        <EmptyModelState provider={provider} hasProviderAccounts={hasProviderAccounts} account={account}
          filteredEmpty={hasAnyCatalogModels && effectiveMode === "freeOnly"}
          onResetFilter={() => changeFilter("freeFirst")} />
      </VStack>}
      {hasPricing && hasAnyCatalogModels && <ModelPricingFilterBar mode={effectiveMode}
        revealed={revealed} onChange={changeFilter} />}
    </VStack>
  </ModelTreePanel>
}
