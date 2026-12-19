import { Capsule, Circle, HStack, Rectangle, ZStack, type DynamicShapeStyle } from "scripting"
import { accountPlatforms, PlatformMark } from "./AccountMenuRow"
import { PressButton } from "./ActionControls"
import { layout, modelPalette, nativeGlass, palette } from "./DashboardTheme"
import type { AccountProvider } from "./accountGraphLayout"

export type AccountChartControls = {
  activeProvider?: AccountProvider
  accountCount?: (provider: AccountProvider) => number
  isDisabled: (provider: AccountProvider) => boolean
  toggleAccount: (provider: AccountProvider) => void
}

export const accountChartButtonWidth = layout.accountControlWidth
export const accountChartButtonHeight = layout.hitTarget
export const accountChartControlsWidth = 2 * (accountChartButtonWidth + layout.accountControlPadding) + layout.accountControlDivider
const tapSize = { width: accountChartButtonWidth, height: accountChartButtonHeight }

const activeLensFill = {
  workbuddy: {
    light: { gradient: [{ color: "rgba(218,242,229,0.92)", location: 0 }, { color: "rgba(186,228,208,0.68)", location: 1 }],
      startPoint: { x: 0, y: 0 }, endPoint: { x: 1, y: 1 } },
    dark: { gradient: [{ color: "rgba(121,221,181,0.26)", location: 0 }, { color: "rgba(62,158,122,0.12)", location: 1 }],
      startPoint: { x: 0, y: 0 }, endPoint: { x: 1, y: 1 } },
  },
  raccoon: {
    light: { gradient: [{ color: "rgba(214,234,248,0.94)", location: 0 }, { color: "rgba(182,216,242,0.70)", location: 1 }],
      startPoint: { x: 0, y: 0 }, endPoint: { x: 1, y: 1 } },
    dark: { gradient: [{ color: "rgba(147,198,242,0.26)", location: 0 }, { color: "rgba(68,132,192,0.12)", location: 1 }],
      startPoint: { x: 0, y: 0 }, endPoint: { x: 1, y: 1 } },
  },
} satisfies Record<AccountProvider, DynamicShapeStyle>

function ProviderButton({ provider, controls }: { provider: AccountProvider; controls: AccountChartControls }) {
  const active = controls.activeProvider === provider
  const disabled = controls.isDisabled(provider)
  const count = controls.accountCount?.(provider) ?? 0
  const name = accountPlatforms[provider].name
  const ink = accountPlatforms[provider].ink
  const selectAnimation = active ? Animation.spring({ duration: 0.36, bounce: 0.24 }) : Animation.easeOut(0.2)
  return <PressButton title={`${name} 账户`} value={active ? "已展开" : count > 0 ? `${count} 个账号` : "未登录"}
    disabled={disabled} feedbackScale={0.88}
    hint={active ? "收起登录与账号管理" : `展开 ${name} 登录与账号管理`}
    action={() => controls.toggleAccount(provider)}>
    <ZStack frame={tapSize} contentShape="circle" accessibilityHidden
      opacity={disabled ? 0.36 : active ? 1 : controls.activeProvider ? 0.56 : 0.96}
      animation={{ animation: Animation.easeOut(0.2), value: controls.activeProvider ?? "closed" }}>
      <Circle fill={activeLensFill[provider]} frame={{ width: 34, height: 34 }}
        opacity={active ? 1 : 0} scaleEffect={active ? 1 : 0.56}
        animation={{ animation: selectAnimation, value: active }} />
      <Circle stroke={{ shapeStyle: ink, strokeStyle: { lineWidth: 1.05 } }} frame={{ width: 34, height: 34 }}
        opacity={active ? 0.48 : 0} scaleEffect={active ? 1 : 0.72}
        animation={{ animation: selectAnimation, value: active }} />
      <ZStack frame={{ width: 24, height: 24 }} scaleEffect={active ? 1.08 : 0.96}
        animation={{ animation: selectAnimation, value: active }}>
        <PlatformMark provider={provider} size={21} />
      </ZStack>
      <Circle fill={ink} frame={{ width: 4.5, height: 4.5 }} offset={{ x: 10.5, y: -9.5 }}
        opacity={!active && count > 0 ? 0.78 : 0} scaleEffect={!active && count > 0 ? 1 : 0.2}
        animation={{ animation: selectAnimation, value: !active && count > 0 }} />
      <Circle fill={ink} frame={{ width: 3.5, height: 3.5 }} offset={{ x: 0, y: 15 }}
        opacity={active ? 0.92 : 0} scaleEffect={active ? 1 : 0.2}
        animation={{ animation: selectAnimation, value: active }} />
    </ZStack>
  </PressButton>
}

// Unified Liquid Glass capsule: two provider lenses inside one continuous glass body.
export function AccountChartCapsule({ controls }: { controls: AccountChartControls }) {
  return <HStack spacing={0} fixedSize padding={{ horizontal: layout.accountControlPadding }}
    background={{ style: palette.glassFill, shape: "capsule" }}
    {...nativeGlass("capsule")}
    overlay={<Capsule stroke={{ shapeStyle: palette.glassRim, strokeStyle: { lineWidth: 0.75 } }}
      allowsHitTesting={false} accessibilityHidden />}>
    <ProviderButton provider="workbuddy" controls={controls} />
    <Rectangle fill={modelPalette.edge} opacity={0.55} frame={{ width: layout.accountControlDivider, height: 15 }}
      accessibilityHidden allowsHitTesting={false} />
    <ProviderButton provider="raccoon" controls={controls} />
  </HStack>
}
