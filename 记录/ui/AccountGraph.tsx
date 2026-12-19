import { VStack, useState, type VirtualNode } from "scripting"
import type { AccountProvider } from "./accountGraphLayout"
import { AccountFlowTopology, type AccountFlowNode } from "./AccountFlowTree"
import { AccountMenuRow, type AccountRowPresentation } from "./AccountMenuRow"

export type GraphNotice = { message?: string; error?: string; busy?: boolean; waiting?: boolean }

// Upstream messages can contain a service name even when our own labels do not.
export function rowMessage(value: string) {
  return value.replace(/(?:work|code)\s*buddy/gi, "").replace(/\s+/g, " ").replace(/\s*([，。！？])/g, "$1").trim()
}
function rowAction(action: () => unknown, report: (message: string) => void) {
  return async () => {
    report("")
    try { await action() }
    catch { report("操作未完成，请重试") }
  }
}

export function switchAccountRow(update: () => void, animation = Animation.easeOut(0.14)) {
  let applied = false
  const commit = () => { if (!applied) { applied = true; update() } }
  try { void withAnimation(animation, commit).catch(commit) }
  catch { commit() }
}

export type GraphChoice = AccountRowPresentation & {
  label?: string; detail?: string; action: () => unknown; disabled?: boolean
}

export function AccountGraphCard({ provider, header, notice, choices, extraNodes, columns }: {
  provider?: AccountProvider; header?: VirtualNode; notice?: GraphNotice; choices: GraphChoice[]; extraNodes?: AccountFlowNode[]
  columns?: 1 | 2
}) {
  const [failure, setFailure] = useState("")
  const error = failure || notice?.error
  const message = error ? rowMessage(error) || "操作未完成" : notice?.message
  const choiceNodes: AccountFlowNode[] = choices.map(({ action, label, detail, disabled, ...row }, index) => ({
    key: `${row.title}-${index}`, title: label ?? row.title, hint: detail,
    value: row.busy ? "正在处理" : row.value, danger: row.danger, disabled: disabled || row.busy,
    emphasized: row.variant === "action",
    action: rowAction(action, setFailure), content: <AccountMenuRow accent={provider} {...row} />,
  }))
  const mergedNodes = extraNodes?.length ? [...choiceNodes, ...extraNodes] : choiceNodes
  return <VStack key={provider ? `account-card-${provider}` : undefined} alignment="leading" spacing={6}
    frame={{ maxWidth: "infinity", alignment: "leading" }} transition={Transition.opacity()}>
    {!!header && <VStack spacing={0} frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }}>{header}</VStack>}
    {!!message && <AccountMenuRow icon={error ? "error" : "waiting"} title={error ? "操作未完成" : message}
      subtitle={error ? message : undefined} danger={!!error} accent={provider} />}
    {!!mergedNodes.length && <AccountFlowTopology key={`${provider ?? "default"}-${mergedNodes.map(node => node.key).join("|")}`} provider={provider} nodes={mergedNodes} columns={columns} />}
  </VStack>
}
