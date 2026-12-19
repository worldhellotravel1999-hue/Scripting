import { Circle, HStack, Image, Path2D, PathShape, ProgressView, RoundedRectangle, Text, VStack, ZStack, type DynamicShapeStyle, type VirtualNode } from "scripting"
import { modelPalette, nativeGlass, palette } from "./DashboardTheme"
import type { AccountProvider } from "./accountGraphLayout"
import { AccountLineIcon, type LineAccountIcon } from "./AccountLineIcons"

export const accountIconSize = 26
const wrap = { horizontal: false, vertical: true }
export const accountMenuColors = {
  surface: { light: "#FFFEFC", dark: "#212624" },
  label: { light: "#101012", dark: "#F8F8FA" },
  secondary: { light: "#707075", dark: "#ACACB2" },
  divider: { light: "#DDDFDA", dark: "#414744" },
  chevron: { light: "#BEBEC3", dark: "#77777D" },
  danger: { light: "#CF2A25", dark: "#FF6961" },
} as const

const lineIcons = {
  safari: "safari", key: "key", cn: "cn", intl: "intl", legacy: "legacy",
  account: "account", credits: "credits", quota: "quota", renew: "renew",
  remove: "remove", replace: "replace", back: "back", cancel: "cancel", confirm: "confirm",
  waiting: "waiting", error: "error", updated: "updated", uid: "uid", email: "email", usage: "usage",
} satisfies Record<LineAccountIcon, LineAccountIcon>
export type AccountMenuIcon = keyof typeof lineIcons | AccountProvider

const iconWellTone: Record<AccountMenuIcon, DynamicShapeStyle> = {
  workbuddy: palette.greenWash, raccoon: palette.blueWash,
  safari: palette.blueWash, key: palette.orangeWash,
  cn: palette.greenWash, intl: palette.blueWash, legacy: palette.orangeWash,
  account: palette.blueWash, credits: palette.orangeWash, quota: palette.blueWash,
  renew: palette.blueWash, remove: palette.redWash, replace: palette.orangeWash,
  back: palette.well, cancel: palette.well, confirm: palette.greenWash,
  waiting: palette.orangeWash, error: palette.redWash, updated: palette.well,
  uid: palette.blueWash, email: palette.greenWash, usage: palette.blueWash,
}

export const accountPlatforms = {
  workbuddy: { name: "WorkBuddy", ink: { light: "#117557", dark: "#79DDB5" } },
  raccoon: { name: "CodeBuddy", ink: { light: "#3881BB", dark: "#93C6F2" } },
} as const

const providerGlassRim = {
  workbuddy: {
    light: { gradient: [{ color: "rgba(255,255,255,0.95)", location: 0 }, { color: "rgba(17,117,87,0.28)", location: 1 }],
      startPoint: { x: 0, y: 0 }, endPoint: { x: 1, y: 1 } },
    dark: { gradient: [{ color: "rgba(121,221,181,0.34)", location: 0 }, { color: "rgba(121,221,181,0.10)", location: 1 }],
      startPoint: { x: 0, y: 0 }, endPoint: { x: 1, y: 1 } },
  },
  raccoon: {
    light: { gradient: [{ color: "rgba(255,255,255,0.95)", location: 0 }, { color: "rgba(56,129,187,0.28)", location: 1 }],
      startPoint: { x: 0, y: 0 }, endPoint: { x: 1, y: 1 } },
    dark: { gradient: [{ color: "rgba(147,198,242,0.34)", location: 0 }, { color: "rgba(147,198,242,0.10)", location: 1 }],
      startPoint: { x: 0, y: 0 }, endPoint: { x: 1, y: 1 } },
  },
} satisfies Record<AccountProvider, DynamicShapeStyle>

// Provider marks use the page's thin-line language on a shared 26 pt grid.
const markGrid = 26
const markPoint = (x: number, y: number, scale: number) => ({ x: x * scale, y: y * scale })

function drawWorkBuddy(path: Path2D, scale: number) {
  const pt = (x: number, y: number) => markPoint(x, y, scale)
  path.move(pt(11.8, 7.4))
  path.addLine(pt(14.2, 7.4))
  path.addCurve(pt(20.8, 10.2), pt(18.2, 7.4), pt(20.2, 8.0))
  path.addCurve(pt(21.6, 15.2), pt(22.3, 12.6), pt(22.1, 14.2))
  path.addCurve(pt(15.4, 21.6), pt(20.8, 19.2), pt(18.6, 21.6))
  path.addLine(pt(10.6, 21.6))
  path.addCurve(pt(4.4, 15.2), pt(7.4, 21.6), pt(4.2, 19.2))
  path.addCurve(pt(5.2, 10.2), pt(3.9, 14.2), pt(4.0, 12.6))
  path.addCurve(pt(11.8, 7.4), pt(5.6, 8.0), pt(7.8, 7.4))
  path.closeSubpath()
  path.move(pt(5.4, 10.0))
  path.addLine(pt(4.9, 4.9))
  path.addCurve(pt(10.4, 7.9), pt(6.6, 6.2), pt(8.8, 7.2))
  path.move(pt(20.6, 10.0))
  path.addLine(pt(21.1, 4.9))
  path.addCurve(pt(15.6, 7.9), pt(19.4, 6.2), pt(17.2, 7.2))
  path.move(pt(10.2, 12.6))
  path.addLine(pt(10.2, 15.6))
  path.move(pt(15.8, 12.6))
  path.addLine(pt(15.8, 15.6))
}

function drawCodeBuddyOutline(path: Path2D, scale: number) {
  const pt = (x: number, y: number) => markPoint(x, y, scale)
  path.move(pt(12.6, 8.4))
  path.addLine(pt(13.4, 8.4))
  path.addCurve(pt(21.4, 12.4), pt(18.4, 8.4), pt(21.0, 9.2))
  path.addCurve(pt(20.8, 17.6), pt(21.8, 15.4), pt(21.4, 17.0))
  path.addCurve(pt(13.0, 21.6), pt(18.6, 20.2), pt(16.0, 21.6))
  path.addCurve(pt(5.2, 17.6), pt(10.0, 21.6), pt(7.4, 20.2))
  path.addCurve(pt(4.6, 12.4), pt(4.6, 17.0), pt(4.2, 15.4))
  path.addCurve(pt(12.6, 8.4), pt(5.0, 9.2), pt(7.6, 8.4))
  path.closeSubpath()
  path.move(pt(5.1, 10.4))
  path.addCurve(pt(5.7, 5.0), pt(4.8, 7.4), pt(5.0, 5.8))
  path.addCurve(pt(10.4, 8.0), pt(7.8, 4.2), pt(9.6, 5.8))
  path.move(pt(20.9, 10.4))
  path.addCurve(pt(20.3, 5.0), pt(21.2, 7.4), pt(21.0, 5.8))
  path.addCurve(pt(15.6, 8.0), pt(18.2, 4.2), pt(16.4, 5.8))
  path.addEllipse({ x: 6.8 * scale, y: 11.3 * scale, width: 5.8 * scale, height: 5.0 * scale })
  path.addEllipse({ x: 13.4 * scale, y: 11.3 * scale, width: 5.8 * scale, height: 5.0 * scale })
  path.move(pt(12.6, 13.8))
  path.addLine(pt(13.4, 13.8))
}

function drawCodeBuddyInk(path: Path2D, scale: number) {
  path.addEllipse({ x: 8.75 * scale, y: 12.8 * scale, width: 1.9 * scale, height: 1.9 * scale })
  path.addEllipse({ x: 15.35 * scale, y: 12.8 * scale, width: 1.9 * scale, height: 1.9 * scale })
  path.addEllipse({ x: 11.75 * scale, y: 17.5 * scale, width: 2.5 * scale, height: 1.6 * scale })
}

export function PlatformMark({ provider, size }: { provider: AccountProvider; size: number }) {
  const ink = accountPlatforms[provider].ink
  const frame = { width: size, height: size }
  const lineWidth = Math.max(1.25, size * 0.065)
  const stroke = { shapeStyle: ink, strokeStyle: { lineWidth, lineCap: "round" as const, lineJoin: "round" as const } }
  const scaleOf = (drawn: { width: number; height: number }) => Math.min(drawn.width, drawn.height) / markGrid
  if (provider === "workbuddy") return <PathShape frame={frame} allowsHitTesting={false} accessibilityHidden
    stroke={stroke} draw={(path, drawn) => drawWorkBuddy(path, scaleOf(drawn))} />
  return <ZStack frame={frame} allowsHitTesting={false} accessibilityHidden>
    <PathShape frame={frame} stroke={stroke} draw={(path, drawn) => drawCodeBuddyOutline(path, scaleOf(drawn))} />
    <PathShape frame={frame} fill={ink} draw={(path, drawn) => drawCodeBuddyInk(path, scaleOf(drawn))} />
  </ZStack>
}

function MenuIcon({ name, accent, emphasized }: { name: AccountMenuIcon; accent?: AccountProvider; emphasized?: boolean }) {
  const ring = emphasized && accent ? accountPlatforms[accent].ink : undefined
  return <ZStack frame={{ width: 26, height: 26 }} accessibilityHidden>
    <Circle fill={iconWellTone[name]} frame={{ width: 26, height: 26 }} />
    {ring && <Circle stroke={{ shapeStyle: ring, strokeStyle: { lineWidth: 0.85 } }} frame={{ width: 26, height: 26 }} opacity={0.32} />}
    {name === "workbuddy" || name === "raccoon"
      ? <PlatformMark provider={name} size={17} />
      : <AccountLineIcon name={lineIcons[name]} size={16} />}
  </ZStack>
}

export type AccountRowVariant = "default" | "action" | "ghost"

export type AccountRowPresentation = {
  icon: AccountMenuIcon; title: string; value?: string; disclosure?: boolean; busy?: boolean; danger?: boolean
  variant?: AccountRowVariant; accent?: AccountProvider
}

const rowRadius = 12
const rowShape = { type: "rect" as const, cornerRadius: rowRadius }

// Frosted Liquid Glass node card with circular icon well and provider-tinted specular rim.
export function AccountMenuRow({ icon, avatar, title, value, subtitle, detail, disclosure, busy, danger, truncate, heading, variant = "default", accent }:
  AccountRowPresentation & {
    avatar?: VirtualNode; subtitle?: string; detail?: VirtualNode; divider?: boolean; truncate?: boolean; heading?: boolean
  }) {
  const isAction = variant === "action"
  const isGhost = variant === "ghost"
  const fill = danger ? palette.glassDangerFill : heading || isAction ? palette.glassElevated : isGhost ? palette.band : palette.glassFill
  const rim = danger ? palette.glassDangerRim : isAction && accent ? providerGlassRim[accent] : isGhost ? palette.edge : palette.glassRim
  const titleColor = danger ? palette.red : isGhost ? modelPalette.muted : modelPalette.ink
  return <HStack spacing={8} padding={{ horizontal: 10, vertical: heading ? 8 : 6 }} contentShape="rect"
    frame={{ minWidth: 0, maxWidth: "infinity", minHeight: 38, alignment: "leading" }}
    background={{ style: fill, shape: rowShape }}
    {...(isGhost ? {} : nativeGlass(rowShape))}
    overlay={<RoundedRectangle cornerRadius={rowRadius} stroke={{ shapeStyle: rim, strokeStyle: { lineWidth: isAction ? 0.85 : 0.7 } }}
      allowsHitTesting={false} accessibilityHidden />}>
    {avatar ?? <MenuIcon name={icon} accent={accent} emphasized={isAction} />}
    <VStack alignment="leading" spacing={2} frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }}>
      <HStack spacing={6} frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }}>
        <Text font={heading ? 13.5 : 12.5} fontWeight={heading || isAction ? "semibold" : "medium"}
          foregroundStyle={titleColor}
          accessibilityAddTraits={heading ? "isHeader" : undefined} multilineTextAlignment="leading"
          lineLimit={truncate ? 1 : 2} truncationMode="middle" minScaleFactor={0.82}
          frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }}>{title}</Text>
        {!!value && <Text font={10.5} fontWeight="medium" monospacedDigit
          foregroundStyle={danger ? palette.red : modelPalette.muted}
          padding={{ horizontal: 6, vertical: 2 }}
          background={{ style: danger ? palette.redWash : palette.well, shape: "capsule" }}
          lineLimit={1} minScaleFactor={0.78} layoutPriority={1}>{value}</Text>}
        {busy ? <ProgressView controlSize="small" tint={modelPalette.muted} frame={{ width: 14, height: 14 }} accessibilityHidden />
          : disclosure && <Image systemName="chevron.right" font={10} fontWeight="semibold" foregroundStyle={palette.faint}
            accessibilityHidden />}
      </HStack>
      {!!subtitle && <Text font={11} foregroundStyle={danger ? palette.red : modelPalette.muted} multilineTextAlignment="leading"
        lineLimit={4} fixedSize={wrap}>{subtitle}</Text>}
      {detail}
    </VStack>
  </HStack>
}
