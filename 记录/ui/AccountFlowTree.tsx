import { Circle, HStack, PathShape, Rectangle, VStack, ZStack, useEffect, useState, type DynamicShapeStyle, type VirtualNode } from "scripting"
import { PressButton } from "./ActionControls"
import { accountPlatforms } from "./AccountMenuRow"
import { modelPalette, palette } from "./DashboardTheme"
import type { AccountProvider } from "./accountGraphLayout"

export const accountFlowColumns = 2
export const accountFlowRowHeight = 46
export const accountFlowNodeHeight = 40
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

function FlowBranchNode({ node, last, column, row, columnCount, revealed, lineTone }: {
  node: AccountFlowNode; last: boolean; column: number; row: number; columnCount: number; revealed: boolean; lineTone: DynamicShapeStyle
}) {
  // Anime.js-inspired timeline stagger: rail -> stem -> curved branch trim -> dot pop -> spring node card.
  const lineDelay = 0.08 + column * 0.05 + Math.min(row, 8) * 0.042
  const badgeIndex = row * columnCount + column
  const dotDelay = lineDelay + 0.09
  const nodeDelay = lineDelay + 0.11 + Math.min(badgeIndex, 12) * 0.028
  const dotColor = node.danger ? palette.red : lineTone
  const branchStroke = { shapeStyle: lineTone, strokeStyle: { lineWidth: 1.15, lineCap: "round" as const, lineJoin: "round" as const } }
  return <HStack spacing={0} frame={{ minWidth: 0, maxWidth: "infinity", minHeight: accountFlowRowHeight, alignment: "leading" }}>
    <ZStack alignment="topLeading" frame={{ width: 14, height: accountFlowRowHeight }}
      allowsHitTesting={false} accessibilityHidden>
      <PathShape stroke={branchStroke} frame={{ width: 14, height: accountFlowRowHeight }}
        opacity={0.76}
        trim={{ from: 0, to: revealed ? 1 : 0 }}
        animation={{ animation: Animation.easeOut(0.26).delay(lineDelay), value: revealed }}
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
        opacity={revealed ? 0.94 : 0} scaleEffect={revealed ? 1 : 0.15}
        animation={{ animation: Animation.spring({ duration: 0.34, bounce: 0.36 }).delay(dotDelay), value: revealed }} />
    </ZStack>
    <VStack spacing={0} padding={{ vertical: 3 }}
      frame={{ minWidth: 0, maxWidth: "infinity", minHeight: accountFlowRowHeight, alignment: "center" }}
      opacity={revealed ? 1 : 0}
      scaleEffect={revealed ? 1 : 0.9}
      offset={{ x: revealed ? 0 : -6, y: revealed ? 0 : 4 }}
      animation={{ animation: Animation.spring({ duration: 0.42, bounce: 0.2 }).delay(nodeDelay), value: revealed }}>
      <PressButton title={node.title} hint={node.hint} value={node.value} danger={node.danger}
        disabled={node.disabled} action={node.action} feedbackScale={0.96}>
        <VStack spacing={0} frame={{ minWidth: 0, maxWidth: "infinity", minHeight: accountFlowNodeHeight, alignment: "center" }}>
          {node.content}
        </VStack>
      </PressButton>
    </VStack>
  </HStack>
}

// Organic curved-branch topology rooted directly at the center icon with choreographed reveal.
export function AccountFlowTopology({ nodes, provider, columns: forcedColumns }: {
  nodes: AccountFlowNode[]; provider?: AccountProvider; columns?: 1 | 2
}) {
  const [revealed, setRevealed] = useState(false)
  const lineTone: DynamicShapeStyle = provider ? accountPlatforms[provider].ink : modelPalette.accent
  const triggerReveal = () => {
    setRevealed(current => current ? current : true)
  }
  useEffect(() => {
    const timer = setTimeout(() => {
      try { void withAnimation(Animation.easeOut(0.01), triggerReveal).catch(triggerReveal) }
      catch { triggerReveal() }
    }, 24)
    return () => clearTimeout(timer)
  }, [])
  if (!nodes.length) return <VStack />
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
  return <VStack spacing={0} frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }} onAppear={triggerReveal}>
    {columnCount > 1 && <HStack spacing={0} frame={{ minWidth: 0, maxWidth: "infinity", minHeight: 1.2, maxHeight: 1.2 }}
      accessibilityHidden allowsHitTesting={false}
      scaleEffect={{ x: revealed ? 1 : 0.04, y: 1, anchor: "center" }}
      opacity={revealed ? 1 : 0}
      animation={{ animation: Animation.easeOut(0.24), value: revealed }}>
      {columns.flatMap((_, index) => [
        index > 0 && <Rectangle key={`flow-rail-gap-${index}`} fill={lineTone} opacity={0.76} frame={{ width: columnGap, height: 1.2 }} />,
        <Rectangle key={`flow-rail-column-${index}`} fill={index === columnCount - 1 ? "clear" : lineTone} opacity={0.76}
          frame={{ minWidth: 0, maxWidth: "infinity", minHeight: 1.2, maxHeight: 1.2 }} />,
      ])}
    </HStack>}
    <HStack spacing={columnGap} alignment="top" frame={{ minWidth: 0, maxWidth: "infinity", alignment: "topLeading" }}>
      {columns.map((column, index) => <VStack key={`flow-column-${index}`} spacing={0} alignment="leading"
        frame={{ minWidth: 0, maxWidth: "infinity", alignment: "topLeading" }}>
        <Rectangle fill={lineTone} opacity={0.76} frame={{ width: 1.2, height: lead }} padding={{ leading: 0.9 }}
          accessibilityHidden allowsHitTesting={false}
          scaleEffect={{ x: 1, y: revealed ? 1 : 0, anchor: "top" }}
          animation={{ animation: Animation.easeOut(0.22).delay(0.04 + index * 0.05), value: revealed }} />
        {column.map((node, row) => <FlowBranchNode key={node.key} node={node} last={row === column.length - 1}
          column={index} row={row} columnCount={columnCount} revealed={revealed} lineTone={lineTone} />)}
      </VStack>)}
    </HStack>
  </VStack>
}
