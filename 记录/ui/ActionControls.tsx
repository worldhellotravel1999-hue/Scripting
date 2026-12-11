import {
  Button, HStack, Image, ProgressView, Script, Text, Toggle, VStack, ZStack, useEffect, useMemo, useRef, useState,
  type ButtonProps, type VirtualNode,
} from "scripting"
import { AccentGlyph, ActionLabel, Outline, accents, layout, palette, type Accent } from "./DashboardTheme"

type Action = () => void | Promise<void>
type Kind = "primary" | "secondary" | "danger" | "quiet"

type PressProps = {
  title: string; action: Action; disabled?: boolean; value?: string; hint?: string; danger?: boolean
  children: NonNullable<ButtonProps["children"]>
}

// Keep the native button responsible for tracking, scroll cancellation and VoiceOver.
// The small release pulse also works for keyboard and accessibility activation.
export function PressButton({ title, action, disabled, value, hint, danger, children }: PressProps) {
  const [pulse, setPulse] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pending = useRef(false)
  useEffect(() => () => { if (timer.current !== null) clearTimeout(timer.current) }, [])
  async function activate() {
    if (disabled || pending.current) return
    pending.current = true
    if (timer.current !== null) clearTimeout(timer.current)
    setPulse(true)
    timer.current = setTimeout(() => {
      timer.current = null
      try { setPulse(false) } catch (error) { console.warn("更新按钮反馈失败", error) }
    }, 105)
    try { await action() }
    catch (error) { await Dialog.alert({ message: error instanceof Error ? error.message : String(error) }) }
    finally { pending.current = false }
  }
  return <Button buttonStyle="plain" role={danger ? "destructive" : undefined} action={() => void activate()}
    disabled={disabled} accessibilityLabel={title} accessibilityValue={value} accessibilityHint={hint}
    scaleEffect={pulse ? 0.975 : 1}
    animation={{ animation: pulse ? Animation.easeOut(0.09) : Animation.spring({ duration: 0.26, bounce: 0.25 }), value: pulse }}>
    <VStack spacing={0}>{children}</VStack>
  </Button>
}

export const calendarTileHeight = 25
export const calendarTileRadius = 4
export const calendarFeedbackDuration = 1_000

const calendarActionColors = {
  green: palette.green,
  blue: palette.blue,
  orange: palette.orange,
  neutral: palette.muted,
}

type CalendarStatusContent = { title: string; icon: string; status: string; tone?: keyof typeof calendarActionColors }
export type CalendarNotice = CalendarStatusContent & { at: number }

export function CalendarStatus({ notice }: { notice?: CalendarNotice }) {
  const [previous, setPrevious] = useState<CalendarStatusContent | null>(null)
  const { title, icon, status, tone } = notice ?? {}
  // Keep the outgoing text in the same row while it fades back to the legend.
  useEffect(() => {
    if (title && icon && status) setPrevious({ title, icon, status, tone })
  }, [title, icon, status, tone])

  const displayed = notice ?? previous
  const active = notice !== undefined
  const animation = { animation: Animation.easeOut(0.14), value: active }
  return <ZStack alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
    <Text font="caption2" foregroundStyle={palette.muted} lineLimit={1} minScaleFactor={0.8}
      opacity={active ? 0 : 1} accessibilityHidden={active} animation={animation}>绿色：活动 · 灰色：未知 · 北京时间</Text>
    <HStack alignment="firstTextBaseline" spacing={5} accessibilityElement="combine" accessibilityHidden={!active}
      opacity={active ? 1 : 0} animation={animation}>
      {displayed && <>
        <Image systemName={displayed.icon} font="caption2" foregroundStyle={calendarActionColors[displayed.tone ?? "neutral"]} accessibilityHidden />
        <Text font="caption2" fontWeight="semibold" foregroundStyle={palette.ink} lineLimit={1}>{displayed.title}</Text>
        <Text font="caption2" foregroundStyle={palette.muted} monospacedDigit lineLimit={1} minScaleFactor={0.8}>{displayed.status}</Text>
      </>}
    </HStack>
  </ZStack>
}

export type CalendarAction = {
  title: string; status: string; icon: string; action: Action; imageAsset?: string
  tone?: keyof typeof calendarActionColors; effect?: "bounce" | "pulse" | "rotate"
  busy?: boolean; disabled?: boolean; hint?: string
}

export function CalendarActionTile({ width, title, status, icon, imageAsset, action, tone = "neutral",
  effect = "bounce", busy = false, disabled = false, hint }: CalendarAction & { width: number }) {
  const [activation, setActivation] = useState(0)
  const image = useMemo(() => imageAsset ? UIImage.fromFile(`${Script.directory}/assets/${imageAsset}`) : null, [imageAsset])
  const ink = calendarActionColors[tone]
  return <PressButton title={title} value={status} hint={hint} disabled={disabled || busy} action={() => {
    setActivation(value => value + 1)
    return action()
  }}>
    <VStack spacing={0} frame={{ width, height: calendarTileHeight }} contentShape="rect" accessibilityHidden
      background={{ style: palette.surface, shape: { type: "rect", cornerRadius: calendarTileRadius } }}
      animation={{ animation: Animation.easeOut(0.24), value: tone }}>
      <ZStack>
        {image ? <Image image={image} renderingMode="original" resizable scaleToFit frame={{ width: 20, height: 20 }}
          opacity={busy ? 0 : disabled ? 0.45 : tone === "neutral" ? 0.65 : 1}
          rotationEffect={effect === "rotate" ? activation * 360 : 0}
          animation={{ animation: Animation.easeOut(0.35), value: activation }} />
          : <Image systemName={icon} font={14} fontWeight="semibold" foregroundStyle={ink}
            opacity={busy ? 0 : 1} contentTransition="symbolEffectReplace"
            symbolEffect={{ effect, value: `${activation}:${icon}:${busy}`, options: { nonRepeating: true } }}
            animation={{ animation: Animation.easeOut(0.23), value: icon }} />}
        {busy && <ProgressView controlSize="mini" tint={ink} />}
      </ZStack>
    </VStack>
  </PressButton>
}

type ActionProps = {
  title: string; icon: string; action: Action; kind?: Kind; busy?: boolean; disabled?: boolean
  completed?: boolean; accent?: Accent; accessibilityLabel?: string; iconOnly?: boolean; compact?: boolean; glyph?: VirtualNode
}

export function ActionButton({ title, icon, action, kind = "secondary", busy = false, disabled,
  completed = false, accent = "blue", accessibilityLabel, iconOnly = false, compact = false, glyph }: ActionProps) {
  const primary = kind === "primary" && !completed
  const colors = accents[accent]
  const ink = completed ? palette.green : kind === "danger" ? palette.red : primary ? colors.ink : palette.ink
  const fill = completed ? palette.greenWash : primary ? colors.wash : palette.band
  const spinner = busy && !completed ? <ProgressView controlSize="small" tint={ink} frame={{ width: 14, height: 14 }} /> : undefined
  const label = <ActionLabel title={iconOnly ? undefined : title} icon={completed ? "checkmark" : icon} glyph={completed ? undefined : spinner ?? glyph} ink={ink} fill={fill} emphasized={primary} compact={compact} />
  return <VStack alignment="leading" spacing={0} opacity={disabled && !busy && !completed ? 0.55 : 1}>
    {completed ? <VStack accessibilityElement="combine" accessibilityLabel={accessibilityLabel ?? title}>{label}</VStack>
      : <PressButton title={accessibilityLabel ?? title} value={busy ? "处理中" : undefined}
        danger={kind === "danger"} disabled={disabled || busy} action={action}>
        {label}
      </PressButton>}
  </VStack>
}

function SpinningGlyph({ icon }: { icon: string }) {
  const [turn, setTurn] = useState(false)
  return <Image systemName={icon} font="subheadline" fontWeight="semibold" accessibilityHidden
    rotationEffect={turn ? 360 : 0} animation={{ animation: Animation.linear(0.9).repeatForever(false), value: turn }}
    onAppear={() => setTurn(true)} />
}

export function IconAction({ title, icon, action, busy = false, disabled = false, success = false, danger = false, rotateWhileBusy = false }: {
  title: string; icon: string; action: Action; busy?: boolean; disabled?: boolean; success?: boolean; danger?: boolean; rotateWhileBusy?: boolean
}) {
  const done = success && !busy
  const glyph = busy ? (rotateWhileBusy ? <SpinningGlyph icon={icon} /> : <ProgressView controlSize="small" tint={palette.muted} />) : undefined
  return <PressButton title={busy ? `${title}，处理中` : done ? `${title}，已完成` : title} disabled={busy || disabled} danger={danger} action={action}>
    <VStack spacing={0} opacity={disabled && !busy ? 0.55 : 1}>
      <ActionLabel icon={done ? "checkmark" : icon} glyph={glyph} ink={done ? palette.green : danger ? palette.red : palette.muted} />
    </VStack>
  </PressButton>
}

export function SettingSwitch({ title, detail, value, onChanged, disabled = false, icon, accent = "blue", heading = false }: {
  title: string; detail?: string; value: boolean; onChanged: (value: boolean) => void; disabled?: boolean; icon?: string; accent?: Accent; heading?: boolean
}) {
  return <Toggle toggleStyle="switch" value={value} disabled={disabled} tint={palette.greenBright}
    accessibilityLabel={title} accessibilityHint={detail} onChanged={next => { if (!disabled && next !== value) onChanged(next) }}>
    <VStack alignment="leading" spacing={4} frame={{ maxWidth: "infinity", minHeight: 44, alignment: "leading" }} contentShape="rect">
      <HStack spacing={6}>
        {icon ? <AccentGlyph icon={icon} accent={accent} /> : null}
        <Text font={heading ? "headline" : "subheadline"} fontWeight={heading ? "semibold" : "medium"}
          foregroundStyle={palette.ink} accessibilityAddTraits={heading ? "isHeader" : undefined}>{title}</Text>
      </HStack>
      {detail ? <Text font="caption" foregroundStyle={palette.muted} fixedSize={{ horizontal: false, vertical: true }} contentTransition="opacity">{detail}</Text> : null}
    </VStack>
  </Toggle>
}
