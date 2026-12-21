import { Rectangle, VStack, useEffect, useState, type DynamicShapeStyle, type VirtualNode } from "scripting"
import type { AccountProvider } from "./accountGraphLayout"
import { AccountFlowTopology, type AccountFlowNode } from "./AccountFlowTree"
import { AccountMenuRow, accountPlatforms, type AccountRowPresentation } from "./AccountMenuRow"
import { modelPalette } from "./DashboardTheme"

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
  const [headerShown, setHeaderShown] = useState(false)
  const hasTop = !!header || !!message
  const lineTone: DynamicShapeStyle = provider ? accountPlatforms[provider].ink : modelPalette.accent
  useEffect(() => {
    setHeaderShown(false)
    const timer = setTimeout(() => { try { setHeaderShown(true) } catch {} }, 24)
    return () => clearTimeout(timer)
  }, [provider, hasTop])
  return <VStack key={provider ? `account-card-${provider}` : undefined} alignment="leading" spacing={0}
    frame={{ maxWidth: "infinity", alignment: "leading" }} transition={Transition.opacity()}>
    {!!header && <VStack spacing={0} padding={{ bottom: message ? 6 : 0 }}
      frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }}
      opacity={headerShown ? 1 : 0}
      scaleEffect={headerShown ? 1 : 0.94}
      offset={{ x: 0, y: headerShown ? 0 : -4 }}
      animation={{ animation: Animation.spring({ duration: 0.34, bounce: 0.16 }), value: headerShown }}>{header}</VStack>}
    {!!message && <VStack spacing={0} frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }}
      opacity={headerShown ? 1 : 0}
      scaleEffect={headerShown ? 1 : 0.95}
      animation={{ animation: Animation.spring({ duration: 0.32, bounce: 0.16 }), value: headerShown }}>
      <AccountMenuRow icon={error ? "error" : "waiting"} title={error ? "操作未完成" : message}
        subtitle={error ? message : undefined} danger={!!error} accent={provider} />
    </VStack>}
    {hasTop && !!mergedNodes.length && <VStack spacing={0} frame={{ minWidth: 0, maxWidth: "infinity", alignment: "center" }}
      allowsHitTesting={false} accessibilityHidden>
      <Rectangle fill={lineTone} opacity={headerShown ? 0.84 : 0}
        frame={{ width: 1.25, height: 8 }}
        scaleEffect={{ x: 1, y: headerShown ? 1 : 0, anchor: "top" }}
        animation={{ animation: Animation.easeOut(0.18), value: headerShown }} />
    </VStack>}
    {!!mergedNodes.length && <AccountFlowTopology key={`${provider ?? "default"}-${mergedNodes.map(node => node.key).join("|")}`} provider={provider} nodes={mergedNodes} columns={columns} />}
  </VStack>
}
