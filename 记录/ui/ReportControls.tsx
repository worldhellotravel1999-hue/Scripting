import { Button, Circle, Group, HStack, Image, Script, Text, TextField, VStack, useEffect, useRef, useState, type VirtualNode } from "scripting"
import { gatewayState, serviceAddress, serviceDefaultHost, setGlobalServiceEnabled, setLanEnabled, startGateway, stopGateway, subscribeGateway } from "../local/gateway"
import { addressHost, listenPort, setAddressHost, setListenPort } from "../local/store"
import { saveUiPreferences, uiPreferences } from "../local/uiPreferences"
import { ActionButton, IconAction, PressButton } from "./ActionControls"
import { Hairline, layout, palette, ReportHeader } from "./DashboardTheme"
import { alertError } from "./Shared"

type ConnectionSettings = { host: string; portText: string; lan: boolean }
const lanWarning = "局域网明文无鉴权，仅限可信网络"
const lanShort = "局域网明文无鉴权"
const codeAddress = { light: "#1F6796", dark: "#8DD5FF" } as const
const codeNumber = { light: "#A65225", dark: "#FFB878" } as const
const connectionFontSize = 13
const connectionValueFrame = { maxWidth: "infinity", minHeight: layout.hitTarget, alignment: "leading" } as const

function ServiceRow({ label, children }: { label: string; children: VirtualNode }) {
  return <HStack alignment="firstTextBaseline" spacing={8} frame={connectionValueFrame} contentShape="rect">
    <Text font={connectionFontSize} foregroundStyle={palette.muted} frame={{ width: 100, alignment: "leading" }}>{label}</Text>
    {children}
  </HStack>
}

function animateSettings(update: () => void) {
  let applied = false
  const commit = () => { if (!applied) { applied = true; update() } }
  try { void withAnimation(Animation.spring({ duration: 0.34, bounce: 0.1 }), commit).catch(commit) }
  catch { commit() }
}

export function useServiceControl(onChanged: () => void) {
  const [, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const sync = () => setRevision(value => value + 1)
  useEffect(() => subscribeGateway(sync), [])

  const service = gatewayState()

  async function perform(action: () => Promise<void>, accountsChanged = false) {
    if (lock.current) return false
    lock.current = true
    setBusy(true)
    let failed = false
    let failure: unknown
    try { await action() }
    catch (error) { failed = true; failure = error }
    finally {
      lock.current = false
      setBusy(false)
      sync()
      if (accountsChanged) onChanged()
      if (Script.supportsMinimization()) Script.enableMinimize(gatewayState().running)
    }
    if (failed) await alertError(failure)
    return !failed
  }

  async function toggle(next: boolean) { await perform(() => setGlobalServiceEnabled(next), true) }
  function saveSettings({ host, portText, lan }: ConnectionSettings) {
    return perform(async () => {
      const port = Number(portText.trim())
      if (!/^\d+$/.test(portText.trim()) || port < 1 || port > 65535) throw new Error("端口必须是 1–65535 的整数")
      const current = gatewayState()
      const oldHost = addressHost("")
      const oldPort = listenPort()
      const restart = current.running && current.port !== port
      try {
        if (host.trim() !== oldHost) setAddressHost(host)
        if (port !== oldPort) setListenPort(port)
        if (restart) await stopGateway()
        if (lan !== current.lan) setLanEnabled(lan)
        if (restart) await startGateway()
      } catch (error) {
        try {
          if (addressHost("") !== oldHost) setAddressHost(oldHost)
          if (listenPort() !== oldPort) setListenPort(oldPort)
          if (gatewayState().lan !== current.lan) setLanEnabled(current.lan)
          if (restart && !gatewayState().running) await startGateway()
        } catch { throw new Error(`${String(error)}。连接设置或原监听恢复失败。`) }
        throw error
      }
    })
  }

  // 允许局域网访问是开关式操作：点按立即写盘并按需重启监听，不必再找一个「完成」键。
  // 使用已保存的主机名与端口，避免把未提交的草稿一并写入。
  async function applyLan(enabled: boolean) {
    await saveSettings({ host: addressHost(""), portText: String(listenPort()), lan: enabled })
  }

  return { service, busy, toggle, save: saveSettings, applyLan,
    baseURL: `${serviceAddress()}/v1`, host: addressHost(""), defaultHost: serviceDefaultHost(), port: listenPort(),
    minimize: Script.supportsMinimization() ? () => { void Script.minimize() } : undefined }
}

type ServiceState = ReturnType<typeof useServiceControl>

type ConnectionDraft = { host: string; portText: string }
type DraftEdits = { host: boolean; port: boolean }

function ConnectionFields({ control, draft, edits, onHost, onPort, onLan, onSubmit }: {
  control: ServiceState; draft: ConnectionDraft; edits: DraftEdits
  onHost: (value: string) => void; onPort: (value: string) => void; onLan: (value: boolean) => void
  onSubmit: () => void | Promise<void>
}) {
  const { service, busy } = control
  // 没被用户改过的字段跟随已保存值，改过的保留草稿；草稿放在常驻的 ServiceControl 里，收起展开不丢。
  const host = edits.host ? draft.host : control.host
  const portText = edits.port ? draft.portText : String(control.port)
  const lan = service.lan
  const listenerChanged = Number(portText) !== control.port

  return <VStack alignment="leading" spacing={0} frame={{ maxWidth: "infinity", alignment: "leading" }}>
    <ServiceRow label="主机名或 IP">
      <TextField title="主机名或 IP" prompt={control.defaultHost} value={host} onChanged={onHost} disabled={busy}
        textFieldStyle="plain" autocorrectionDisabled textInputAutocapitalization="never" submitLabel="done" onSubmit={onSubmit}
        font={connectionFontSize} fontDesign="monospaced" foregroundStyle={codeAddress} frame={connectionValueFrame} />
    </ServiceRow>
    <Hairline />
    <ServiceRow label="监听端口">
      <TextField title="监听端口" value={portText} onChanged={onPort} disabled={busy} keyboardType="numbersAndPunctuation"
        submitLabel="done" onSubmit={onSubmit} textFieldStyle="plain" font={connectionFontSize} fontDesign="monospaced"
        foregroundStyle={codeNumber} frame={connectionValueFrame} />
    </ServiceRow>
    <Hairline />
    <PressButton title="允许局域网访问" value={lan ? "开启" : "关闭"}
      hint="点按立即切换并保存" disabled={busy} action={() => onLan(!lan)}>
      <ServiceRow label="允许局域网访问">
        <HStack alignment="firstTextBaseline" spacing={8} frame={connectionValueFrame}>
          <Text font={connectionFontSize} fontDesign="monospaced" foregroundStyle={lan ? palette.green : palette.muted}
            underline="secondaryLabel">{lan ? "1" : "0"}</Text>
          <Text font={11} foregroundStyle={palette.muted} opacity={0.85} lineLimit={1} accessibilityHidden># 0 关闭 · 1 开启</Text>
        </HStack>
      </ServiceRow>
    </PressButton>
    <Hairline />
    {service.running && listenerChanged && <Text font="caption2" foregroundStyle={palette.muted} lineLimit={1}
      padding={{ vertical: 4 }}>提交后重启生效</Text>}
  </VStack>
}

export function ServiceControl({ control, accountsLink, demoMode = false, hasRealData = true, onExitDemo, onEnterDemo }: {
  control: ServiceState; accountsLink?: VirtualNode; demoMode?: boolean; hasRealData?: boolean
  onExitDemo?: () => void; onEnterDemo?: () => void
}) {
  const { service, busy, toggle, save, applyLan, baseURL, minimize } = control
  const [expanded, setExpanded] = useState(() => uiPreferences().serviceSettingsExpanded)
  // 草稿放在这个常驻组件里：收起连接设置只是隐藏表单，草稿不再随组件卸载而丢失。
  const [draft, setDraft] = useState<ConnectionDraft>(() => ({ host: control.host, portText: String(control.port) }))
  const [edits, setEdits] = useState<DraftEdits>({ host: false, port: false })
  const status = busy ? "处理中…" : service.running ? "监听中" : "未监听"
  const statusInk = busy ? palette.blue : service.running ? palette.green : palette.muted
  const scope = service.lan ? "局域网访问" : "仅本机访问"
  const controlsTitle = service.running ? "停止服务" : "启动服务"
  const runtimeIssues = [service.running ? service.backgroundIssue : "", service.activityIssue].filter(Boolean)
  const notice = service.lastError
    ? service.lastError.replace(/\s+/g, " ").trim()
    : [service.lan ? (runtimeIssues.length ? lanShort : lanWarning) : "", ...runtimeIssues]
      .filter(Boolean).join(" · ")
  const setSettingsExpanded = (value: boolean) => {
    setExpanded(value)
    saveUiPreferences({ serviceSettingsExpanded: value })
  }
  const collapseSettings = () => animateSettings(() => setSettingsExpanded(false))
  const editHost = (value: string) => { setEdits(current => ({ ...current, host: true })); setDraft(current => ({ ...current, host: value })) }
  const editPort = (value: string) => { setEdits(current => ({ ...current, port: true })); setDraft(current => ({ ...current, portText: value })) }
  const changeLan = (value: boolean) => applyLan(value)
  async function toggleService() {
    if (service.running) { await toggle(false); return }
    if (!hasRealData) { onEnterDemo?.(); return }
    await toggle(true)
  }
  async function submit() {
    if (busy) return
    const host = edits.host ? draft.host : control.host
    const portText = edits.port ? draft.portText : String(control.port)
    const dirty = host.trim() !== control.host || portText.trim() !== String(control.port)
    if (!dirty) { setEdits({ host: false, port: false }); collapseSettings(); return }
    if (await save({ host, portText, lan: service.lan })) {
      setEdits({ host: false, port: false })
      collapseSettings()
    }
  }
  const addressSummary = <VStack alignment="leading" spacing={0} padding={{ horizontal: 7, bottom: 7 }}
    frame={{ maxWidth: "infinity", alignment: "leading" }} contentShape="rect">
    <HStack spacing={5} frame={{ maxWidth: "infinity", minHeight: layout.hitTarget, alignment: "leading" }}>
      <Circle fill={statusInk} frame={{ width: 5, height: 5 }} accessibilityHidden />
      <Text font="caption2" fontWeight="semibold" foregroundStyle={statusInk}>{status}</Text>
      <Text font="caption2" foregroundStyle={palette.muted}>{scope}</Text>
    </HStack>
    <VStack alignment="leading" spacing={4}>
      <Text font="caption2" foregroundStyle={palette.muted}>Base URL</Text>
      <Text font="caption" fontDesign="monospaced" foregroundStyle={codeAddress}
        lineLimit={1} minScaleFactor={0.78} truncationMode="middle">{baseURL}</Text>
    </VStack>
  </VStack>

  return <VStack alignment="leading" spacing={12} padding={{ horizontal: layout.gutter, top: 14 }}
    onAppear={() => { if (!demoMode) setExpanded(uiPreferences().serviceSettingsExpanded) }}
    onDisappear={demoMode ? undefined : collapseSettings}>
    <ReportHeader title={demoMode ? "本地演示数据" : "服务概览"} icon={demoMode ? "sparkles" : "server.rack"} trailing={accountsLink} />
    <VStack alignment="leading" spacing={2} padding={{ horizontal: layout.serviceBandInset, vertical: 6 }}
      frame={{ maxWidth: "infinity", alignment: "leading" }} background={{ style: palette.greenWash, shape: { type: "rect", cornerRadius: layout.radius } }}>
      <HStack spacing={8} padding={{ horizontal: layout.serviceRowInset }}>
        <HStack spacing={5} frame={{ maxWidth: "infinity", alignment: "leading" }}>
          <Image systemName="network" font="caption2" foregroundStyle={palette.green} accessibilityHidden />
          <Text font="caption2" fontWeight="semibold" foregroundStyle={palette.ink} accessibilityAddTraits="isHeader">{demoMode ? "HTTP API 服务 · 只读" : "HTTP API 服务"}</Text>
        </HStack>
        {minimize && service.running && <IconAction title="收起界面" icon="rectangle.compress.vertical" disabled={busy} action={minimize} />}
        {demoMode
          ? <ActionButton title="退出演示" icon="xmark" kind="quiet" iconOnly action={() => onExitDemo?.()} />
          : <ActionButton title={controlsTitle} icon={service.running ? "stop.fill" : "play.fill"}
            kind={service.running ? "danger" : "primary"} accent="green" iconOnly busy={busy} action={toggleService} />}
      </HStack>
      <VStack alignment="leading" spacing={0} frame={{ maxWidth: "infinity", alignment: "leading" }}
        background={{ style: palette.band, shape: { type: "rect", cornerRadius: layout.smallRadius } }}>
        <VStack spacing={0} contextMenu={{ menuItems: <Group>
          <Button title="复制 Base URL" systemImage="doc.on.doc" action={() => Pasteboard.setString(baseURL)} />
        </Group> }}>
          <PressButton title="连接设置" value={`${expanded && !demoMode ? "已展开" : "已折叠"}，${status}，${scope}，Base URL ${baseURL}`}
            hint={demoMode ? "退出演示后可修改" : expanded ? "点按收起" : "点按展开"} disabled={busy || demoMode}
            action={() => animateSettings(() => setSettingsExpanded(!expanded))}>
            {addressSummary}
          </PressButton>
        </VStack>
        {expanded && !demoMode && <VStack alignment="leading" spacing={0} padding={{ horizontal: 7 }} frame={{ maxWidth: "infinity", alignment: "leading" }}>
          <Hairline />
          <ConnectionFields control={control} draft={draft} edits={edits} onHost={editHost} onPort={editPort}
            onLan={changeLan} onSubmit={submit} />
        </VStack>}
      </VStack>
      {notice !== "" && <HStack alignment="center" spacing={5} padding={{ horizontal: layout.serviceRowInset, top: 3, bottom: 1 }}>
        <Image systemName="exclamationmark.triangle" font="caption2" foregroundStyle={palette.orange} accessibilityHidden />
        <Text font="caption2" foregroundStyle={palette.orange} lineLimit={1} minScaleFactor={0.8} truncationMode="tail">
          {notice}
        </Text>
      </HStack>}
    </VStack>
  </VStack>
}
