import { Capsule, DragGesture, RoundedRectangle, VStack, ZStack, useEffect, useRef, useState, type MutableRefObject, type DragGestureDetails, type VirtualNode } from "scripting"
import type { Account, ModelEntry } from "../local/store"
import type { AccountChartControls } from "./AccountChartCapsule"
import { layout, modelPalette, palette } from "./DashboardTheme"
import { ProviderModels } from "./ProviderModels"
import type { ModelActions } from "./Sync"
import type { ModelProvider } from "./providerModelLayout"

function isHorizontal({ width, height }: DragGestureDetails["translation"]) {
  return Math.abs(width) > 1.4 * Math.abs(height)
}

function SwipeIndicator({ showProgress }: { showProgress: MutableRefObject<((progress: number) => void) | null> }) {
  const [{ progress, visible }, setIndicator] = useState({ progress: 0, visible: false })
  useEffect(() => {
    let hideTimer: ReturnType<typeof setTimeout> | undefined
    showProgress.current = value => {
      if (hideTimer !== undefined) clearTimeout(hideTimer)
      setIndicator({ progress: value, visible: true })
      hideTimer = setTimeout(() => {
        try { setIndicator(current => ({ ...current, visible: false })) }
        catch (error) { console.warn("隐藏模型图滑动指示条失败", error) }
      }, 650)
    }
    return () => {
      showProgress.current = null
      if (hideTimer !== undefined) clearTimeout(hideTimer)
    }
  }, [showProgress])

  return <VStack spacing={0} frame={{ maxWidth: "infinity" }} allowsHitTesting={false} accessibilityHidden>
    <ZStack alignment="leading" frame={{ width: 44, height: 3 }} opacity={visible ? 1 : 0}
      animation={{ animation: Animation.easeOut(0.16), value: visible }}>
      <Capsule fill={modelPalette.edge} />
      <Capsule fill={modelPalette.muted} frame={{ width: 20, height: 3 }} offset={{ x: progress * 24, y: 0 }} />
    </ZStack>
  </VStack>
}

export function ModelStatistics({ items, actions, demoCatalog, account, flow, flowClosing = false, flowLabel, visible = true }: {
  items: Account[]; actions: ModelActions; demoCatalog?: ModelEntry[]; account: AccountChartControls
  flow?: VirtualNode; flowClosing?: boolean; flowLabel?: string; visible?: boolean
}) {
  const [selected, setSelected] = useState<ModelProvider | null>(null)
  const showProgress = useRef<((progress: number) => void) | null>(null)
  const provider = selected ?? (!items.length || items.some(item => item.site !== "raccoon") ? "workbuddy" : "raccoon")
  useEffect(() => { if (account.activeProvider) setSelected(account.activeProvider) }, [account.activeProvider])
  const accountControls: AccountChartControls = {
    ...account,
    toggleAccount: next => {
      if (account.isDisabled(next)) return
      setSelected(next)
      account.toggleAccount(next)
    },
  }
  const page = provider === "raccoon" ? 1 : 0
  const swipe = DragGesture({ minDistance: 24, coordinateSpace: "global" })
    .onChanged(({ translation }) => {
      if (isHorizontal(translation)) {
        showProgress.current?.(Math.min(1, Math.max(0, page - translation.width / 80)))
      }
    })
    .onEnded(({ translation }) => {
      if (!isHorizontal(translation)) return
      const next = Math.abs(translation.width) < 36 ? provider : translation.width < 0 ? "raccoon" : "workbuddy"
      showProgress.current?.(next === "raccoon" ? 1 : 0)
      if (next !== provider) setSelected(next)
    })

  return <VStack alignment="leading" spacing={4} padding={{ horizontal: 10, top: 8, bottom: 8 }}
    frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }}
    background={{ style: palette.blueWash, shape: { type: "rect", cornerRadius: layout.reportRadius - 6 } }}
    overlay={<RoundedRectangle cornerRadius={layout.reportRadius - 6}
      stroke={{ shapeStyle: palette.glassRim, strokeStyle: { lineWidth: 0.7 } }}
      allowsHitTesting={false} accessibilityHidden />}>
    <ProviderModels key={provider} provider={provider} items={items} demoCatalog={demoCatalog} actions={actions}
      account={accountControls} flow={flow} flowClosing={flowClosing} flowLabel={flowLabel} swipeGesture={swipe} visible={visible} />
    {!!items.length && !flow && <SwipeIndicator showProgress={showProgress} />}
  </VStack>
}
