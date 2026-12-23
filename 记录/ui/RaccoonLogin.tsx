import { AbortController, HStack, Text, VStack, useEffect, useRef, useState } from "scripting"
import { accounts, type Account } from "../local/store"
import { importRaccoonFromKeychain } from "../local/raccoonKeychainLogin"
import { signInRaccoonOnWeb } from "../local/raccoonWebLogin"
import { ensureModelCatalog } from "../local/gateway"
import type { AccountFlowNode } from "./AccountFlowTree"
import { ActionButton } from "./ActionControls"
import { AccountGraphCard, rowMessage, switchAccountRow } from "./AccountGraph"
import { AccountConfirmation, useAccountConfirmation } from "./AccountConfirmation"
import { palette } from "./DashboardTheme"
import { refreshBalanceAfterMutation } from "./balanceRefresh"
import { Failure } from "./Shared"

// Official-site login only. The script never renders or handles account passwords.
export function useRaccoonLogin(onChanged: () => void) {
  const [view, setView] = useState<{ open: boolean; account?: Account }>({ open: false })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [hint, setHint] = useState("")
  const replacement = useAccountConfirmation()
  const [operation, setOperation] = useState<"web" | "import" | null>(null)
  const lock = useRef(false), mounted = useRef(true), active = useRef<AbortController | null>(null)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; active.current?.abort() }
  }, [])
  function show(account?: Account) {
    if (!mounted.current || lock.current || account && account.site !== "raccoon") return
    setError(""); setHint("")
    switchAccountRow(() => setView({ open: true, account }))
  }
  function close() {
    if (!mounted.current || lock.current) return
    switchAccountRow(() => setView({ open: false }))
    setError(""); setHint("")
  }
  async function run(method: "web" | "import") {
    if (!mounted.current || lock.current) return false
    lock.current = true; setBusy(true); setError(""); setHint(""); setOperation(method)
    const controller = new AbortController()
    active.current = controller
    try {
      const value = method === "web" ? await signInRaccoonOnWeb(view.account?.uid, controller.signal)
        : await importRaccoonFromKeychain(view.account?.uid, controller.signal, replacement.ask)
      if (!mounted.current || controller.signal.aborted) return false
      if (!value) {
        if (method === "web") setHint("未检测到已登录账号，完成官网登录后页面将自动关闭")
        return false
      }
      if (value.site !== "raccoon" || !accounts().some(item => item.uid === value.uid && item.site === "raccoon")) {
        setError("账号已登录但未成功写入本地列表，请重试")
        return false
      }
      switchAccountRow(() => setView({ open: false }))
      onChanged()
      void refreshBalanceAfterMutation(value.uid).catch(() => {})
      void ensureModelCatalog().then(() => { if (mounted.current) onChanged() }).catch(() => {})
      return true
    } catch (cause) {
      if (mounted.current && !controller.signal.aborted)
        setError(cause instanceof Error ? cause.message : method === "web" ? "网页登录未完成，请重试" : "凭据导入未完成，请重试")
      return false
    } finally {
      lock.current = false; active.current = null
      if (mounted.current) { setBusy(false); setOperation(null) }
    }
  }
  return { ...view, busy, operation, error: rowMessage(error), hint: rowMessage(hint), pending: replacement.pending,
    show, close, start: () => run("web"), importFromKeychain: () => run("import") }
}

export function RaccoonLoginControls({ login, count, disabled = false, embedded = false, graph = false, extraNodes, closing = false }: {
  login: ReturnType<typeof useRaccoonLogin>; count: number; disabled?: boolean; embedded?: boolean; graph?: boolean
  extraNodes?: AccountFlowNode[]; closing?: boolean
}) {
  const blocked = disabled || login.busy
  const graphBlocked = useRef(blocked)
  const graphMounted = useRef(true)
  graphBlocked.current = blocked
  useEffect(() => {
    graphMounted.current = true
    return () => { graphMounted.current = false }
  }, [])
  if (login.pending) return <AccountConfirmation provider="raccoon" decision={login.pending} kind="replace" />
  if (graph) return <AccountGraphCard provider="raccoon" closing={closing}
    extraNodes={!login.open ? extraNodes : undefined}
    notice={{ busy: login.busy, error: login.error, message: login.busy
      ? (login.operation === "import" ? "正在读取钥匙串…" : "正在打开官网登录，完成后将自动保存…")
      : (login.hint || undefined) }}
    choices={[
      { icon: "safari", title: "网页登录", disclosure: true, variant: "action", label: "网页登录", detail: "通过官网完成登录授权",
        busy: login.operation === "web", disabled: blocked, action: () => { if (graphMounted.current && !graphBlocked.current) return login.start() } },
      { icon: "key", title: "钥匙串导入", disclosure: true, variant: "action", label: "从钥匙串导入", detail: "读取已保存的登录凭据",
        busy: login.operation === "import", disabled: blocked, action: () => { if (graphMounted.current && !graphBlocked.current) return login.importFromKeychain() } },
      ...(login.open ? [{ icon: "back" as const, title: "返回", variant: "ghost" as const, retract: true, label: "返回账号管理", disabled: login.busy,
        action: () => { if (graphMounted.current && !login.busy) login.close() } }] : []),
    ]} />
  return <VStack alignment="leading" spacing={6} frame={{ maxWidth: "infinity", alignment: "leading" }}>
    {!login.open ? !embedded && <HStack spacing={8}>
      <VStack frame={{ maxWidth: "infinity", alignment: "leading" }}>
        {count > 0 && <Text font="caption" foregroundStyle={palette.muted} monospacedDigit>{`${count} 个账户`}</Text>}
      </VStack>
      <ActionButton title="𝙰𝚍𝚍 𝙰𝚌𝚌𝚝" accessibilityLabel="添加账号" icon="plus" iconOnly
        kind={count ? "secondary" : "primary"} disabled={blocked} action={() => login.show()} />
    </HStack> : <HStack spacing={6} frame={{ maxWidth: "infinity", alignment: "leading" }} transition={Transition.opacity()}>
      <ActionButton title="𝙱𝚊𝚌𝚔" accessibilityLabel="收起登录方式" icon="chevron.left" compact iconOnly disabled={blocked} action={login.close} />
      <ActionButton title="𝚂𝚊𝚏𝚊𝚛𝚒" accessibilityLabel="使用 Safari 登录" icon="safari" iconOnly compact
        kind="primary" busy={login.operation === "web"} disabled={blocked} action={async () => { await login.start() }} />
      <ActionButton title="𝙺𝚎𝚢𝚌𝚑𝚊𝚒𝚗" accessibilityLabel="选择登录凭据" icon="key" iconOnly compact
        busy={login.operation === "import"} disabled={blocked} action={async () => { await login.importFromKeychain() }} />
    </HStack>}
    {!!login.error && <Failure error={login.error} />}
  </VStack>
}
