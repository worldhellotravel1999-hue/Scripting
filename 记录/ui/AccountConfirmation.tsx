import { useEffect, useRef, useState } from "scripting"
import { AccountGraphCard, switchAccountRow } from "./AccountGraph"
import { AccountMenuRow } from "./AccountMenuRow"
import type { AccountProvider } from "./accountGraphLayout"

type Decision = { name: string; answer: (accepted: boolean) => void }

// Each prompt owns its pending operation. A stale button cannot approve a later request.
export function useAccountConfirmation() {
  const active = useRef<Decision | null>(null)
  const mounted = useRef(true)
  const [pending, setPending] = useState<Decision | null>(null)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; active.current?.answer(false) }
  }, [])
  function ask(name: string) {
    return new Promise<boolean>(resolve => {
      if (!mounted.current || active.current) { resolve(false); return }
      const decision: Decision = { name, answer: accepted => {
        if (active.current !== decision) return
        active.current = null
        if (mounted.current) switchAccountRow(() => setPending(null))
        resolve(accepted && mounted.current)
      } }
      active.current = decision
      switchAccountRow(() => setPending(decision))
    })
  }
  return { pending, ask }
}

// Every caller must identify the operation. A deletion also needs the selected account ID.
type ConfirmationProps = { provider: AccountProvider; decision: Decision } & (
  { kind: "remove"; removeUid: string } | { kind: "replace"; removeUid?: never }
)

export function AccountConfirmation({ provider, decision, kind, removeUid }: ConfirmationProps) {
  const remove = kind === "remove"
  const question = remove
    ? (decision.name === removeUid ? "确认删除该账号？" : `确认删除 ${decision.name}？`)
    : `替换 ${decision.name} 的凭据？`
  const detail = remove ? "将移除本机与同步凭据，保留历史调用记录" : "将覆盖当前已保存的登录凭据"
  const header = <AccountMenuRow icon={remove ? "error" : "replace"} title={question} heading danger={remove}
    subtitle={remove ? `UID：${removeUid}\n${detail}` : detail} />
  return <AccountGraphCard provider={provider} header={header} choices={[
    { icon: "cancel", title: "取消", action: () => decision.answer(false) },
    { icon: remove ? "remove" : "confirm", title: remove ? "确认删除" : "确认替换", detail, danger: remove, action: () => decision.answer(true) },
  ]} />
}
