import {
  Button, HStack, Image, ProgressView, Text, VStack, useEffect, useRef, useState,
  type ButtonProps, type VirtualNode,
} from "scripting"
import { AccentGlyph, ActionLabel, accents, palette, type Accent } from "./DashboardTheme"

type Action = () => void | Promise<void>
type Kind = "primary" | "secondary" | "danger" | "quiet"

export type PressProps = {
  title: string; action: Action; disabled?: boolean; value?: string; hint?: string; danger?: boolean
  children: NonNullable<ButtonProps["children"]>; feedbackScale?: number | false
}

// Keep the native button responsible for tracking, scroll cancellation and VoiceOver.
// The small release pulse also works for keyboard and accessibility activation.
export function PressButton({ title, action, disabled, value, hint, danger, children, feedbackScale = 0.975 }: PressProps) {
  const [pulse, setPulse] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pending = useRef(false)
  useEffect(() => () => { if (timer.current !== null) clearTimeout(timer.current) }, [])
  async function activate() {
    if (disabled || pending.current) return
    pending.current = true
    if (feedbackScale !== false) {
      if (timer.current !== null) clearTimeout(timer.current)
      setPulse(true)
      timer.current = setTimeout(() => {
        timer.current = null
        try { setPulse(false) } catch (error) { console.warn("更新按钮反馈失败", error) }
      }, 105)
    }
    try { await action() }
    catch (error) { await Dialog.alert({ message: error instanceof Error ? error.message : String(error) }) }
    finally { pending.current = false }
  }
  return <Button buttonStyle="plain" role={danger ? "destructive" : undefined} action={() => void activate()}
    disabled={disabled} accessibilityLabel={title} accessibilityValue={value} accessibilityHint={hint}
    {...(feedbackScale === false ? {} : {
      scaleEffect: pulse ? feedbackScale : 1,
      animation: { animation: pulse ? Animation.easeOut(0.09) : Animation.spring({ duration: 0.26, bounce: 0.25 }), value: pulse },
    })}>
    <VStack spacing={0}>{children}</VStack>
  </Button>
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


