import { HStack, Image, Script, Text, VStack, useEffect, useRef, useState, type VirtualNode } from "scripting"
import { accountCredentialVersion, saveCredential, saveCredentialIfCurrent, type Account, type Site } from "../local/store"
import { beginLogin, parseKeychainWorkBuddy, pollLogin, refreshAccountAvatar, type LoginSession } from "../local/upstream"
import { ActionButton } from "./ActionControls"
import { refreshBalanceAfterMutation } from "./balanceRefresh"
import { Failure, Hint } from "./Shared"
import { layout, palette } from "./DashboardTheme"

export const addAccountTitle = "𝙰𝚍𝚍 𝙰𝚌𝚌𝚝"

type LoginView = { step: "idle" | "site" } | { step: "method"; account?: Account }

export function useAccountLogin(onChanged: () => void) {
  const [view, setView] = useState<LoginView>({ step: "idle" })
  const [rowRevision, setRowRevision] = useState(0)
  const account = view.step === "method" ? view.account : undefined
  const expectedUid = account?.uid
  const [session, setSession] = useState<LoginSession | null>(null)
  const [operation, setOperation] = useState<"safari" | "check" | "import" | null>(null)
  const busy = operation !== null
  const [result, setResult] = useState("")
  const [error, setError] = useState("")
  const inFlight = useRef(false)
  const mounted = useRef(true)
  const activeSession = useRef<LoginSession | null>(null)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  function complete(uid: string, message: string) {
    if (mounted.current) {
      setResult(message)
      setView({ step: "idle" })
    }
    onChanged()
    void refreshBalanceAfterMutation(uid).catch(() => { /* Keep the last available balance. */ })
    void refreshAccountAvatar(uid).catch(() => { /* An unavailable profile does not interrupt sign-in. */ })
  }

  async function start(site: Site) {
    if (inFlight.current) return
    inFlight.current = true
    setOperation("safari"); setResult(""); setError("")
    let current = activeSession.current
    let returned = false
    try {
      if (!current) {
        current = await beginLogin(site)
        if (!mounted.current) return
        activeSession.current = current
        setSession(current)
      }
      await Safari.present(current.url, false)
      returned = true
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { inFlight.current = false; setOperation(null) }
    if (returned && current && mounted.current) await poll(current)
  }

  async function poll(current: LoginSession) {
    if (!mounted.current || inFlight.current || activeSession.current?.state !== current.state) return
    inFlight.current = true
    setOperation("check")
    try {
      const value = await pollLogin(current, expectedUid)
      if (value) {
        activeSession.current = null
        setSession(null)
        complete(value.uid, `授权成功：${value.nickname}`)
      }
    } catch (cause) {
      activeSession.current = null
      setSession(null)
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { inFlight.current = false; setOperation(null) }
  }

  async function importFromKeychain(fallbackSite: Site) {
    if (inFlight.current || activeSession.current) return
    inFlight.current = true
    setOperation("import"); setResult(""); setError("")
    try {
      const expectedVersion = expectedUid ? accountCredentialVersion(expectedUid) : null
      if (expectedUid && expectedVersion === null) throw new Error("账号已移除，请返回账号列表。")
      const options = { title: "选择 WorkBuddy 凭据", prompt: "请选择一条 WorkBuddy 登录凭据。" }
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
      if (!value) { setResult("所选记录不是可识别的 WorkBuddy 登录凭据，已跳过。"); return }
      if (expectedUid && value.uid !== expectedUid) throw new Error("所选凭据与当前账号 UID 不一致")
      const version = expectedUid ? expectedVersion : accountCredentialVersion(value.uid)
      if (version !== null) {
        if (!await Dialog.confirm({ message: `将替换 ${value.nickname} 的现有登录凭据，确定继续吗？`, confirmLabel: "替换", cancelLabel: "取消" })) return
        saveCredentialIfCurrent(value, version)
      } else saveCredential(value)
      complete(value.uid, `已导入 ${value.nickname}`)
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
    const timer = setInterval(() => { void poll(session) }, 3000)
    return () => clearInterval(timer)
  }, [session])

  function cancel() {
    if (inFlight.current) return
    activeSession.current = null
    setSession(null)
    setError("")
    setResult("已取消等待授权。")
  }

  function show(next: LoginView) {
    if (inFlight.current || activeSession.current) return
    setError("")
    setResult("")
    setView(next)
    setRowRevision(value => value + 1)
  }

  return { account, step: view.step, rowRevision, session, operation, busy, result, error, start, importFromKeychain, cancel, show }
}

const loginSites = [
  { site: "cn", title: "𝙲𝙽", label: "China", icon: "location" },
  { site: "intl", title: "𝙸𝚗𝚝𝚕", label: "International", icon: "globe" },
  { site: "workbuddy", title: "𝙻𝚎𝚐𝚊𝚌𝚢", label: "Legacy International", icon: "clock.arrow.circlepath" },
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

export function AddAccountControls({ authorization, primary, disabled, login }: {
  authorization: string; primary: boolean; disabled?: boolean; login: ReturnType<typeof useAccountLogin>
}) {
  const [icons] = useState(() => ({
    add: UIImage.fromFile(`${Script.directory}/assets/add-account.jpeg`),
    browser: UIImage.fromFile(`${Script.directory}/assets/add-browser.webp`),
    keychain: UIImage.fromFile(`${Script.directory}/assets/add-keychain.jpeg`),
    sites: {
      cn: UIImage.fromFile(`${Script.directory}/assets/site-cn.png`),
      intl: UIImage.fromFile(`${Script.directory}/assets/site-intl.png`),
      workbuddy: UIImage.fromFile(`${Script.directory}/assets/site-workbuddy.png`),
    },
  }))
  const { account, rowRevision, session, show, step } = login
  const methodDisabled = login.busy || (!account && disabled)

  return <VStack alignment="leading" spacing={4} frame={{ maxWidth: "infinity", alignment: "leading" }}>
    {step === "idle" ? <HStack spacing={8}>
      <Text font="caption" foregroundStyle={palette.muted} monospacedDigit
        frame={{ maxWidth: "infinity", alignment: "leading" }}>{authorization}</Text>
      <ActionButton title={addAccountTitle} accessibilityLabel="添加账号" icon="plus"
        glyph={loginGlyph(icons.add)}
        kind={primary ? "primary" : "secondary"} disabled={disabled || login.busy} action={() => show({ step: "method" })} />
    </HStack> : [<InlineLoginRow key={`${rowRevision}:${session ? "waiting" : step}`} buttons={[
      <ActionButton title="𝙱𝚊𝚌𝚔" accessibilityLabel={session ? "Cancel Safari sign-in"
        : step === "method" ? "Back to account overview" : "Back to sign-in methods"}
        icon="chevron.left" compact disabled={login.busy}
        action={session ? login.cancel : () => show({ step: step === "method" ? "idle" : "method" })} />,
      ...(session ? [
        <ActionButton title="𝚁𝚎𝚜𝚞𝚖𝚎" accessibilityLabel="Continue Safari sign-in" icon="safari" glyph={loginGlyph(icons.browser)}
          kind="primary" compact busy={login.operation === "safari"} disabled={login.busy} action={() => login.start(session.site)} />,
      ] : step === "method" ? [
        <ActionButton title="𝚂𝚊𝚏𝚊𝚛𝚒" accessibilityLabel="Sign in with Safari" icon="safari" glyph={loginGlyph(icons.browser)}
          kind="primary" compact busy={login.operation === "safari"} disabled={methodDisabled}
          action={() => account ? login.start(account.site) : show({ step: "site" })} />,
        <ActionButton title="𝙺𝚎𝚢𝚌𝚑𝚊𝚒𝚗" accessibilityLabel="Import from Keychain" icon="key" glyph={loginGlyph(icons.keychain)}
          compact busy={login.operation === "import"} disabled={methodDisabled} action={() => login.importFromKeychain(account?.site ?? "cn")} />,
      ] : loginSites.map(({ site, title, label, icon }) => <ActionButton title={title} accessibilityLabel={label} icon={icon}
        glyph={loginGlyph(icons.sites[site])} compact kind={site === "cn" ? "primary" : "secondary"}
        disabled={disabled || login.busy} action={() => login.start(site)} />)),
    ]} />]}
    {account && <Hint>{`重新授权 · ${account.nickname.trim() || account.uid}`}</Hint>}
    {session && <Hint>{login.operation === "check" ? "正在检查授权结果…" : "在 Safari 完成授权后返回，最多等待 15 分钟。"}</Hint>}
    {!session && login.operation === "safari" && <Hint>正在打开 Safari…</Hint>}
    {!!login.result && <Text font="footnote" foregroundStyle={palette.ink}>{login.result}</Text>}
    {!!login.error && <Failure error={login.error} />}
  </VStack>
}

