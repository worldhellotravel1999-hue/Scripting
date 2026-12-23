import { HStack, Image, Script, Text, VStack, useEffect, useRef, useState, type VirtualNode } from "scripting"
import { accountCredentialVersion, saveCredential, saveCredentialIfCurrent, type Account, type Site } from "../local/store"
import { beginLogin, parseKeychainWorkBuddy, pollLogin, refreshAccountAvatar, type LoginSession } from "../local/upstream"
import { ensureModelCatalog } from "../local/gateway"
import type { AccountFlowNode } from "./AccountFlowTree"
import { ActionButton } from "./ActionControls"
import { refreshBalanceAfterMutation } from "./balanceRefresh"
import { Failure, Hint } from "./Shared"
import { AccountGraphCard, rowMessage, switchAccountRow, type GraphChoice } from "./AccountGraph"
import { AccountConfirmation, useAccountConfirmation } from "./AccountConfirmation"
import { layout, palette } from "./DashboardTheme"

export const addAccountTitle = "𝙰𝚍𝚍 𝙰𝚌𝚌𝚝"

type LoginView = { step: "idle" | "site" } | { step: "method"; account?: Account }

export function useAccountLogin(onChanged: () => void) {
  const [view, setView] = useState<LoginView>({ step: "idle" })
  const [rowRevision, setRowRevision] = useState(0)
  const account = view.step === "method" ? view.account : undefined
  const expectedUid = account?.uid
  const [session, setSession] = useState<LoginSession | null>(null)
  const [operation, setOperation] = useState<"safari" | "import" | null>(null)
  const [checking, setChecking] = useState(false)
  const busy = operation !== null
  const replacement = useAccountConfirmation()
  const [error, setError] = useState("")
  const inFlight = useRef(false)
  const pollInFlight = useRef(false)
  const sessionGen = useRef(0)
  const mounted = useRef(true)
  const activeSession = useRef<LoginSession | null>(null)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; sessionGen.current++ }
  }, [])

  function complete(uid: string) {
    sessionGen.current++
    activeSession.current = null
    if (mounted.current) {
      setSession(null)
      setChecking(false)
      switchAccountRow(() => setView({ step: "idle" }))
    }
    onChanged()
    void refreshBalanceAfterMutation(uid).catch(() => { /* Keep the last available balance. */ })
    void refreshAccountAvatar(uid).catch(() => { /* An unavailable profile does not interrupt sign-in. */ })
    void ensureModelCatalog().then(() => { if (mounted.current) onChanged() }).catch(() => { /* Catalog refreshes again on demand. */ })
  }

  async function start(site: Site) {
    if (inFlight.current) return
    inFlight.current = true
    setOperation("safari"); setError("")
    let current = activeSession.current
    const reusable = !!current && current.site === site && Date.now() - current.startedAt < 14 * 60_000
    if (!reusable) {
      current = null
      activeSession.current = null
      setSession(null)
    }
    const gen = reusable ? sessionGen.current : ++sessionGen.current
    let returned = false
    try {
      if (!current) {
        current = await beginLogin(site)
        if (!mounted.current || sessionGen.current !== gen) return
        activeSession.current = current
        setSession(current)
      }
      await Safari.present(current.url, false)
      returned = true
    } catch (cause) {
      if (mounted.current && sessionGen.current === gen) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    } finally {
      inFlight.current = false
      if (mounted.current) setOperation(null)
    }
    if (returned && current && mounted.current && sessionGen.current === gen) {
      const done = await poll(current)
      if (!done && mounted.current && sessionGen.current === gen && activeSession.current?.state === current.state) {
        setTimeout(() => {
          if (mounted.current && sessionGen.current === gen && activeSession.current?.state === current.state) {
            void poll(current)
          }
        }, 900)
      }
    }
  }

  async function poll(current: LoginSession): Promise<boolean> {
    if (!mounted.current || inFlight.current || pollInFlight.current || activeSession.current?.state !== current.state) return false
    const gen = sessionGen.current
    pollInFlight.current = true
    setChecking(true)
    try {
      const value = await pollLogin(current, expectedUid)
      if (!mounted.current || sessionGen.current !== gen) return false
      if (value) {
        complete(value.uid)
        return true
      }
      return false
    } catch (cause) {
      if (!mounted.current || sessionGen.current !== gen) return false
      sessionGen.current++
      activeSession.current = null
      setSession(null)
      setError(cause instanceof Error ? cause.message : String(cause))
      return false
    } finally {
      pollInFlight.current = false
      if (mounted.current) setChecking(false)
    }
  }

  async function checkNow() {
    const current = activeSession.current
    if (!current) return
    setError("")
    await poll(current)
  }

  async function importFromKeychain(fallbackSite: Site) {
    if (inFlight.current || activeSession.current) return
    inFlight.current = true
    setOperation("import"); setError("")
    try {
      const expectedVersion = expectedUid ? accountCredentialVersion(expectedUid) : null
      if (expectedUid && expectedVersion === null) throw new Error("账号已移除，请返回账号列表。")
      const options = { title: "选择登录凭据", prompt: "请选择当前站点的登录凭据。" }
      let raw: string | null
      try { raw = await Keychain.pick(options) }
      catch (cause) {
        if (!String(cause).includes("picker host")) throw cause
        await new Promise<void>(resolve => setTimeout(resolve, 500))
        raw = await Keychain.pick(options)
      }
      if (raw === null) return
      await new Promise<void>(resolve => setTimeout(resolve, 350))
      const value = parseKeychainWorkBuddy(raw, fallbackSite)
      if (!value) { setError("无法识别所选登录凭据，请重新选择。"); return }
      if (expectedUid && value.uid !== expectedUid) throw new Error("所选凭据与当前账号 UID 不一致")
      const version = expectedUid ? expectedVersion : accountCredentialVersion(value.uid)
      if (version !== null) {
        if (!await replacement.ask(value.nickname.trim() || value.uid) || !mounted.current) return
        saveCredentialIfCurrent(value, version)
      } else saveCredential(value)
      complete(value.uid)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      setError(message.includes("picker host") ? "钥匙串选择窗口未恢复，请返回脚本列表重新运行后再试。" : message)
    } finally {
      await new Promise<void>(resolve => setTimeout(resolve, 400))
      inFlight.current = false
      setOperation(null)
    }
  }

  useEffect(() => {
    if (!session) return
    const timer = setInterval(() => { void poll(session) }, 2_000)
    return () => clearInterval(timer)
  }, [session])

  function cancel() {
    if (inFlight.current) return
    sessionGen.current++
    activeSession.current = null
    setSession(null)
    setChecking(false)
    setError("")
  }

  function show(next: LoginView) {
    if (inFlight.current || activeSession.current) return
    if (next.step === "method" && next.account?.site === "raccoon") return
    setError("")
    switchAccountRow(() => { setView(next); setRowRevision(value => value + 1) })
  }

  return { account, step: view.step, rowRevision, session, operation, busy, checking, pending: replacement.pending,
    error: rowMessage(error), start, checkNow, importFromKeychain, cancel, show }
}

const loginSites = [
  { site: "cn", title: "𝙲𝙽", label: "China", name: "国内", icon: "globe.asia.australia.fill" },
  { site: "intl", title: "𝙸𝚗𝚝𝚕", label: "International", name: "国际", icon: "globe" },
  { site: "workbuddy", title: "𝙻𝚎𝚐𝚊𝚌𝚢", label: "Legacy International", name: "旧国际", icon: "globe" },
] as const

function loginGlyph(image: UIImage | null) {
  return image ? <Image image={image} renderingMode="original" resizable scaleToFit frame={{ width: 16, height: 16 }}
    clipShape={{ type: "rect", cornerRadius: 4 }} accessibilityHidden /> : undefined
}

function InlineLoginRow({ buttons }: { buttons: VirtualNode[] }) {
  const [visibleCount, setVisibleCount] = useState(0)
  useEffect(() => {
    // Reserve the entire row on the first frame, then reveal each button in order.
    const timers = buttons.map((_, index) => setTimeout(() => {
      try { setVisibleCount(count => Math.max(count, index + 1)) }
      catch (error) { console.warn("显示添加账号选项失败", error) }
    }, 35 + index * 75))
    return () => timers.forEach(timer => clearTimeout(timer))
  }, [buttons.length])

  return <HStack spacing={4} frame={{ minHeight: layout.hitTarget, maxWidth: "infinity", alignment: "leading" }}>
    {buttons.map((button, index) => {
      const visible = index < visibleCount
      return <VStack key={index} spacing={0} opacity={visible ? 1 : 0} offset={{ x: visible ? 0 : 6, y: 0 }}
        allowsHitTesting={visible} accessibilityHidden={!visible}
        animation={{ animation: Animation.easeOut(0.24), value: visible }}>{button}</VStack>
    })}
  </HStack>
}

export function AddAccountControls({ authorization, primary, disabled, login, embedded = false, graph = false, extraNodes, closing = false }: {
  authorization: string; primary: boolean; disabled?: boolean; login: ReturnType<typeof useAccountLogin>
  embedded?: boolean; graph?: boolean; extraNodes?: AccountFlowNode[]; closing?: boolean
}) {
  // Only the separate inline controls need bitmap assets.
  const [icons] = useState(() => graph ? null : {
    cn: UIImage.fromFile(`${Script.directory}/assets/site-cn.png`),
    intl: UIImage.fromFile(`${Script.directory}/assets/site-intl.png`),
    workbuddy: UIImage.fromFile(`${Script.directory}/assets/site-workbuddy.png`),
  })
  const { account, rowRevision, session, show, step } = login
  const methodDisabled = login.busy || (!account && disabled)
  const graphBlocked = useRef(!!disabled || login.busy)
  const graphMounted = useRef(true)
  graphBlocked.current = !!disabled || login.busy
  useEffect(() => {
    graphMounted.current = true
    return () => { graphMounted.current = false }
  }, [])
  const guard = (action: () => void | Promise<void>) => () => { if (graphMounted.current && !graphBlocked.current) return action() }
  if (login.pending) return <AccountConfirmation provider="workbuddy" decision={login.pending} kind="replace" />
  if (graph) {
    const blocked = graphBlocked.current
    const choices: GraphChoice[] = session ? [
      { icon: "safari", title: "继续授权", disclosure: true, variant: "action", label: "继续 Safari 授权", detail: "在 Safari 中完成登录",
        busy: login.operation === "safari", disabled: blocked, action: guard(() => login.start(session.site)) },
      { icon: "renew", title: "立即检查", disclosure: true, label: "立即检查授权状态", detail: "完成网页授权后点此立即同步",
        busy: login.checking, disabled: blocked || login.checking, action: guard(() => login.checkNow()) },
    ] : step === "site" ? loginSites.map<GraphChoice>(({ site }) => {
      const name = site === "cn" ? "国内站" : site === "intl" ? "国际站" : "旧国际站"
      const host = site === "cn" ? "codebuddy.cn" : site === "intl" ? "codebuddy.ai" : "workbuddy.ai"
      return { icon: site === "workbuddy" ? "legacy" : site, title: name, value: host, disclosure: true, variant: "action",
        label: `Safari 登录 · ${name}`, detail: `使用 Safari 授权 ${host}`, disabled: blocked, action: guard(() => login.start(site)) }
    }) : [
      { icon: "safari", title: "Safari 登录", disclosure: true, variant: "action", label: "Safari 登录", detail: "跳转 Safari 完成授权",
        busy: login.operation === "safari", disabled: blocked,
        action: guard(() => account ? login.start(account.site) : show({ step: "site" })) },
      { icon: "key", title: "钥匙串导入", disclosure: true, variant: "action", label: "从钥匙串导入", detail: "读取已保存的登录凭据",
        busy: login.operation === "import", disabled: blocked, action: guard(() => login.importFromKeychain(account?.site ?? "cn")) },
    ]
    const message = login.operation === "import" ? "正在读取钥匙串…"
      : login.operation === "safari" ? "正在打开 Safari…"
      : session ? (login.checking ? "正在检查授权结果…" : "请在 Safari 完成授权后返回，系统会自动检测") : undefined
    // The toolbar capsule closes the root menu. Only nested steps need Back.
    if (session || step !== "idle") choices.push({ icon: session ? "cancel" : "back", title: session ? "取消授权" : "返回",
      variant: "ghost", retract: true,
      label: session ? "取消 Safari 授权" : step === "site" ? "返回登录方式" : "返回账号管理",
      disabled: login.busy, action: () => {
        if (!graphMounted.current || login.busy) return
        if (session) login.cancel()
        else show({ step: "idle" })
      } })
    // The three site rows carry a domain capsule, so keep them on one full-width column.
    return <AccountGraphCard key={session ? "waiting" : step} provider="workbuddy" choices={choices}
      columns={!session && step === "site" ? 1 : undefined}
      extraNodes={!session && step === "idle" ? extraNodes : undefined}
      closing={closing}
      notice={{ message, busy: login.busy, error: login.error, waiting: !!session }} />
  }

  return <VStack alignment="leading" spacing={4} frame={{ maxWidth: "infinity", alignment: "leading" }}>
    {step === "idle" ? !embedded && <HStack spacing={8}>
      <Text font="caption" foregroundStyle={palette.muted} monospacedDigit
        frame={{ maxWidth: "infinity", alignment: "leading" }}>{authorization}</Text>
      <ActionButton title={addAccountTitle} accessibilityLabel="添加账号" icon="plus" iconOnly
        kind={primary ? "primary" : "secondary"} disabled={disabled || login.busy} action={() => show({ step: "method" })} />
    </HStack> : [<InlineLoginRow key={`${rowRevision}:${session ? "waiting" : step}`} buttons={[
      <ActionButton title="𝙱𝚊𝚌𝚔" accessibilityLabel={session ? "Cancel Safari sign-in"
        : step === "method" ? "Back to account overview" : "Back to sign-in methods"}
        icon="chevron.left" compact iconOnly disabled={login.busy}
        action={session ? login.cancel : () => show({ step: step === "method" ? "idle" : "method" })} />,
      ...(session ? [
        <ActionButton title="𝚁𝚎𝚜𝚞𝚖𝚎" accessibilityLabel="Continue Safari sign-in" icon="safari" iconOnly
          kind="primary" compact busy={login.operation === "safari"} disabled={login.busy} action={() => login.start(session.site)} />,
      ] : step === "method" ? [
        <ActionButton title="𝚂𝚊𝚏𝚊𝚛𝚒" accessibilityLabel="Sign in with Safari" icon="safari" iconOnly
          kind="primary" compact busy={login.operation === "safari"} disabled={methodDisabled}
          action={() => account ? login.start(account.site) : show({ step: "site" })} />,
        <ActionButton title="𝙺𝚎𝚢𝚌𝚑𝚊𝚒𝚗" accessibilityLabel="Import from Keychain" icon="key" iconOnly
          compact busy={login.operation === "import"} disabled={methodDisabled} action={() => login.importFromKeychain(account?.site ?? "cn")} />,
      ] : loginSites.map(({ site, title, label, icon }) => <ActionButton title={title} accessibilityLabel={label} icon={icon}
        glyph={loginGlyph(icons?.[site] ?? null)} compact kind={site === "cn" ? "primary" : "secondary"}
        disabled={disabled || login.busy} action={() => login.start(site)} />)),
    ]} />]}
    {account && <Hint>{`重新授权 · ${account.nickname.trim() || account.uid}`}</Hint>}
    {session && <Hint>{login.checking ? "正在检查授权结果…" : "在 Safari 完成授权后返回，最多等待 15 分钟。"}</Hint>}
    {!session && login.operation === "safari" && <Hint>正在打开 Safari…</Hint>}
    {!!login.error && <Failure error={login.error} />}
  </VStack>
}
