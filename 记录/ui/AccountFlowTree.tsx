import { Circle, HStack, PathShape, Rectangle, VStack, ZStack, useEffect, useState, type DynamicShapeStyle, type VirtualNode } from "scripting"
import { PressButton } from "./ActionControls"
import { accountPlatforms } from "./AccountMenuRow"
import { modelPalette, palette } from "./DashboardTheme"
import type { AccountProvider } from "./accountGraphLayout"

export const accountFlowColumns = 2
export const accountFlowRowHeight = 46
export const accountFlowNodeHeight = 40
export const accountFlowCloseDurationMs = 230
export const accountFlowStepCloseDurationMs = 165
const columnGap = 8
const lead = 10

export type AccountFlowNode = {
  key: string
  title: string
  hint?: string
  value?: string
  danger?: boolean
  disabled?: boolean
  emphasized?: boolean
  action: () => void | Promise<void>
  content: VirtualNode
}

function FlowBranchNode({ node, last, column, row, rowCount, columnCount, active, closing, lineTone }: {
  node: AccountFlowNode; last: boolean; column: number; row: number; rowCount: number; columnCount: number
  active: boolean; closing: boolean; lineTone: DynamicShapeStyle
}) {
  // Forward timeline: rail -> stem -> curved branch trim -> dot pop -> spring node card.
  const lineDelay = 0.08 + column * 0.05 + Math.min(row, 8) * 0.042
  const badgeIndex = row * columnCount + column
  const dotDelay = lineDelay + 0.09
  const nodeDelay = lineDelay + 0.11 + Math.min(badgeIndex, 12) * 0.028
  // Reverse timeline (closing): bottom-most leaf cards tuck first -> dots shrink -> curved lines retract up into stem.
  const revOrder = Math.max(0, (rowCount - 1 - row) * columnCount + (columnCount - 1 - column))
  const revStep = Math.min(revOrder, 8) * 0.016
  const lineAnim = closing
    ? Animation.easeIn(0.15).delay(0.025 + revStep)
    : Animation.easeOut(0.26).delay(lineDelay)
  const dotAnim = closing
    ? Animation.easeIn(0.12).delay(0.015 + revStep)
    : Animation.spring({ duration: 0.34, bounce: 0.36 }).delay(dotDelay)
  const nodeAnim = closing
    ? Animation.easeIn(0.13).delay(revStep)
    : Animation.spring({ duration: 0.42, bounce: 0.2 }).delay(nodeDelay)

  const dotColor = node.danger ? palette.red : lineTone
  const branchStroke = { shapeStyle: lineTone, strokeStyle: { lineWidth: 1.15, lineCap: "round" as const, lineJoin: "round" as const } }
  return <HStack spacing={0} frame={{ minWidth: 0, maxWidth: "infinity", minHeight: accountFlowRowHeight, alignment: "leading" }}>
    <ZStack alignment="topLeading" frame={{ width: 14, height: accountFlowRowHeight }}
      allowsHitTesting={false} accessibilityHidden>
      <PathShape stroke={branchStroke} frame={{ width: 14, height: accountFlowRowHeight }}
        opacity={active ? 0.76 : 0.35}
        trim={{ from: 0, to: active ? 1 : 0 }}
        animation={{ animation: lineAnim, value: active }}
        draw={(path, size) => {
          const x = 1.5, mid = size.height / 2, r = 7
          if (!last) {
            path.move({ x, y: 0 }).addLine({ x, y: size.height })
            path.move({ x, y: Math.max(0, mid - r) })
            path.addQuadCurve({ x: size.width - 2, y: mid }, { x, y: mid })
          } else {
            path.move({ x, y: 0 }).addLine({ x, y: Math.max(0, mid - r) })
            path.addQuadCurve({ x: size.width - 2, y: mid }, { x, y: mid })
          }
        }} />
      <Circle fill={dotColor} frame={{ width: node.emphasized ? 5.5 : 4.5, height: node.emphasized ? 5.5 : 4.5 }}
        position={{ x: 12.2, y: accountFlowRowHeight / 2 }}
        opacity={active ? 0.94 : 0} scaleEffect={active ? 1 : 0.15}
        animation={{ animation: dotAnim, value: active }} />
    </ZStack>
    <VStack spacing={0} padding={{ vertical: 3 }}
      frame={{ minWidth: 0, maxWidth: "infinity", minHeight: accountFlowRowHeight, alignment: "center" }}
      opacity={active ? 1 : 0}
      scaleEffect={active ? 1 : (closing ? 0.92 : 0.9)}
      offset={{ x: active ? 0 : -6, y: active ? 0 : (closing ? -3 : 4) }}
      allowsHitTesting={active}
      animation={{ animation: nodeAnim, value: active }}>
      <PressButton title={node.title} hint={node.hint} value={node.value} danger={node.danger}
        disabled={node.disabled || closing} action={node.action} feedbackScale={0.96}>
        <VStack spacing={0} frame={{ minWidth: 0, maxWidth: "infinity", minHeight: accountFlowNodeHeight, alignment: "center" }}>
          {node.content}
        </VStack>
      </PressButton>
    </VStack>
  </HStack>
}

// Organic curved-branch topology rooted directly at the center icon with choreographed reveal & reverse retraction.
export function AccountFlowTopology({ nodes, provider, columns: forcedColumns, closing = false }: {
  nodes: AccountFlowNode[]; provider?: AccountProvider; columns?: 1 | 2; closing?: boolean
}) {
  const [entered, setEntered] = useState(false)
  const lineTone: DynamicShapeStyle = provider ? accountPlatforms[provider].ink : modelPalette.accent
  const triggerReveal = () => {
    setEntered(current => current ? current : true)
  }
  useEffect(() => {
    const timer = setTimeout(() => {
      try { void withAnimation(Animation.easeOut(0.01), triggerReveal).catch(triggerReveal) }
      catch { triggerReveal() }
    }, 24)
    return () => clearTimeout(timer)
  }, [])
  if (!nodes.length) return <VStack />
  const active = entered && !closing
  const count = nodes.length
  // A caller can pin a single column so long rows never get squeezed into half width.
  const columnCount = Math.min(count, forcedColumns ?? (count >= 4 ? accountFlowColumns : 1))
  const columns: AccountFlowNode[][] = Array.from({ length: columnCount }, () => [])
  const cursor = { value: 0 }
  for (let column = 0; column < columnCount; column++) {
    const length = Math.floor(count / columnCount) + (column < count % columnCount ? 1 : 0)
    columns[column] = nodes.slice(cursor.value, cursor.value + length)
    cursor.value += length
  }
  const maxRows = Math.max(1, ...columns.map(col => col.length))
  const railAnim = closing ? Animation.easeIn(0.13).delay(0.11) : Animation.easeOut(0.24)
  return <VStack spacing={0} frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }} onAppear={triggerReveal}>
    {columnCount > 1 && <HStack spacing={0} frame={{ minWidth: 0, maxWidth: "infinity", minHeight: 1.2, maxHeight: 1.2 }}
      accessibilityHidden allowsHitTesting={false}
      scaleEffect={{ x: active ? 1 : 0.04, y: 1, anchor: "center" }}
      opacity={active ? 1 : 0}
      animation={{ animation: railAnim, value: active }}>
      {columns.flatMap((_, index) => [
        index > 0 && <Rectangle key={`flow-rail-gap-${index}`} fill={lineTone} opacity={0.76} frame={{ width: columnGap, height: 1.2 }} />,
        <Rectangle key={`flow-rail-column-${index}`} fill={index === columnCount - 1 ? "clear" : lineTone} opacity={0.76}
          frame={{ minWidth: 0, maxWidth: "infinity", minHeight: 1.2, maxHeight: 1.2 }} />,
      ])}
    </HStack>}
    <HStack spacing={columnGap} alignment="top" frame={{ minWidth: 0, maxWidth: "infinity", alignment: "topLeading" }}>
      {columns.map((column, index) => {
        const stemAnim = closing
          ? Animation.easeIn(0.13).delay(0.09 + (columnCount - 1 - index) * 0.02)
          : Animation.easeOut(0.22).delay(0.04 + index * 0.05)
        return <VStack key={`flow-column-${index}`} spacing={0} alignment="leading"
          frame={{ minWidth: 0, maxWidth: "infinity", alignment: "topLeading" }}>
          <Rectangle fill={lineTone} opacity={0.76} frame={{ width: 1.2, height: lead }} padding={{ leading: 0.9 }}
            accessibilityHidden allowsHitTesting={false}
            scaleEffect={{ x: 1, y: active ? 1 : 0, anchor: "top" }}
            animation={{ animation: stemAnim, value: active }} />
          {column.map((node, row) => <FlowBranchNode key={node.key} node={node} last={row === column.length - 1}
            column={index} row={row} rowCount={maxRows} columnCount={columnCount}
            active={active} closing={closing} lineTone={lineTone} />)}
        </VStack>
      })}
    </HStack>
  </VStack>
}
