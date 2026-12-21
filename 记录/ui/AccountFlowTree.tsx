import { Circle, HStack, PathShape, VStack, ZStack, useEffect, useRef, useState, type DynamicShapeStyle, type VirtualNode } from "scripting"
import { PressButton } from "./ActionControls"
import { accountPlatforms } from "./AccountMenuRow"
import { modelPalette, palette } from "./DashboardTheme"
import type { AccountProvider } from "./accountGraphLayout"

export const accountFlowColumns = 2
export const accountFlowRowHeight = 46
export const accountFlowNodeHeight = 40
const columnGap = 8
const forkHeight = 16
export const FLOW_RETRACT_MS = 210

const retractListeners = new Set<() => void>()
export function triggerAccountFlowRetract() {
  for (const listener of [...retractListeners]) {
    try { listener() } catch {}
  }
}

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

function shouldRetractOnTap(node: AccountFlowNode): boolean {
  if (node.key === "return-flow") return true
  return /^(返回|取消)/.test(node.title.trim())
}

function FlowBranchNode({ node, last, column, row, columnCount, revealed, lineTone, onPress }: {
  node: AccountFlowNode; last: boolean; column: number; row: number; columnCount: number; revealed: boolean; lineTone: DynamicShapeStyle
  onPress: () => void | Promise<void>
}) {
  // Open: fork draws -> curved branch trims -> glowing dot pops -> icon card springs out.
  // Close (retract): icon card tucks in -> dot shrinks -> curved branch retracts -> fork retracts.
  const lineDelay = 0.12 + column * 0.04 + Math.min(row, 8) * 0.04
  const badgeIndex = row * columnCount + column
  const dotDelay = lineDelay + 0.08
  const nodeDelay = lineDelay + 0.10 + Math.min(badgeIndex, 12) * 0.024
  const dotColor = node.danger ? palette.red : lineTone
  const branchStroke = { shapeStyle: lineTone, strokeStyle: { lineWidth: 1.25, lineCap: "round" as const, lineJoin: "round" as const } }

  const lineAnim = revealed
    ? Animation.easeOut(0.22).delay(lineDelay)
    : Animation.easeOut(0.13).delay(0.04)
  const dotAnim = revealed
    ? Animation.spring({ duration: 0.32, bounce: 0.36 }).delay(dotDelay)
    : Animation.easeIn(0.09).delay(0.02)
  const cardAnim = revealed
    ? Animation.spring({ duration: 0.38, bounce: 0.24 }).delay(nodeDelay)
    : Animation.easeIn(0.1)

  return <HStack spacing={0} frame={{ minWidth: 0, maxWidth: "infinity", minHeight: accountFlowRowHeight, alignment: "leading" }}>
    <ZStack alignment="topLeading" frame={{ width: 16, height: accountFlowRowHeight }}
      allowsHitTesting={false} accessibilityHidden>
      <PathShape stroke={branchStroke} frame={{ width: 16, height: accountFlowRowHeight }}
        opacity={0.84}
        trim={{ from: 0, to: revealed ? 1 : 0 }}
        animation={{ animation: lineAnim, value: revealed }}
        draw={(path, size) => {
          const x = 1.5, mid = size.height / 2, r = 7.5
          if (!last) {
            path.move({ x, y: 0 }).addLine({ x, y: size.height })
            path.move({ x, y: Math.max(0, mid - r) })
            path.addQuadCurve({ x: size.width - 2, y: mid }, { x, y: mid })
          } else {
            path.move({ x, y: 0 }).addLine({ x, y: Math.max(0, mid - r) })
            path.addQuadCurve({ x: size.width - 2, y: mid }, { x, y: mid })
          }
        }} />
      <Circle fill={dotColor} frame={{ width: node.emphasized ? 9.5 : 8, height: node.emphasized ? 9.5 : 8 }}
        position={{ x: 13.8, y: accountFlowRowHeight / 2 }}
        opacity={revealed ? 0.2 : 0} scaleEffect={revealed ? 1 : 0.1}
        animation={{ animation: dotAnim, value: revealed }} />
      <Circle fill={dotColor} frame={{ width: node.emphasized ? 5.5 : 4.5, height: node.emphasized ? 5.5 : 4.5 }}
        position={{ x: 13.8, y: accountFlowRowHeight / 2 }}
        opacity={revealed ? 0.96 : 0} scaleEffect={revealed ? 1 : 0.15}
        animation={{ animation: dotAnim, value: revealed }} />
    </ZStack>
    <VStack spacing={0} padding={{ vertical: 3 }}
      frame={{ minWidth: 0, maxWidth: "infinity", minHeight: accountFlowRowHeight, alignment: "center" }}
      opacity={revealed ? 1 : 0}
      scaleEffect={{ x: revealed ? 1 : 0.76, y: revealed ? 1 : 0.76, anchor: "leading" }}
      offset={{ x: revealed ? 0 : -12, y: revealed ? 0 : 3 }}
      animation={{ animation: cardAnim, value: revealed }}>
      <PressButton title={node.title} hint={node.hint} value={node.value} danger={node.danger}
        disabled={node.disabled} action={onPress} feedbackScale={0.96}>
        <VStack spacing={0} frame={{ minWidth: 0, maxWidth: "infinity", minHeight: accountFlowNodeHeight, alignment: "center" }}>
          {node.content}
        </VStack>
      </PressButton>
    </VStack>
  </HStack>
}

// Organic center-rooted Bezier topology: draws curved lines out on open and retracts them cleanly on return.
export function AccountFlowTopology({ nodes, provider, columns: forcedColumns }: {
  nodes: AccountFlowNode[]; provider?: AccountProvider; columns?: 1 | 2
}) {
  const [revealed, setRevealed] = useState(false)
  const retracting = useRef(false)
  const retractTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lineTone: DynamicShapeStyle = provider ? accountPlatforms[provider].ink : modelPalette.accent
  const signature = nodes.map(node => node.key).join("|")

  useEffect(() => {
    retracting.current = false
    if (retractTimer.current !== null) {
      clearTimeout(retractTimer.current)
      retractTimer.current = null
    }
    setRevealed(false)
    const timer = setTimeout(() => {
      if (retracting.current) return
      try { setRevealed(true) }
      catch (error) { console.warn("播放树状分支动画失败", error) }
    }, 36)
    return () => {
      clearTimeout(timer)
      if (retractTimer.current !== null) {
        clearTimeout(retractTimer.current)
        retractTimer.current = null
      }
    }
  }, [signature, provider, forcedColumns])

  useEffect(() => {
    const onRetract = () => {
      retracting.current = true
      try { setRevealed(false) } catch {}
    }
    retractListeners.add(onRetract)
    return () => { retractListeners.delete(onRetract) }
  }, [])

  if (!nodes.length) return <VStack />
  const count = nodes.length
  const columnCount = Math.min(count, forcedColumns ?? (count >= 2 ? accountFlowColumns : 1))
  const columns: AccountFlowNode[][] = Array.from({ length: columnCount }, () => [])
  const cursor = { value: 0 }
  for (let column = 0; column < columnCount; column++) {
    const length = Math.floor(count / columnCount) + (column < count % columnCount ? 1 : 0)
    columns[column] = nodes.slice(cursor.value, cursor.value + length)
    cursor.value += length
  }

  const forkStroke = { shapeStyle: lineTone, strokeStyle: { lineWidth: 1.25, lineCap: "round" as const, lineJoin: "round" as const } }
  const forkAnim = revealed
    ? Animation.easeOut(0.22)
    : Animation.easeOut(0.13).delay(0.08)

  const handlePress = (node: AccountFlowNode) => () => {
    if (retracting.current) return
    if (shouldRetractOnTap(node)) {
      retracting.current = true
      setRevealed(false)
      retractTimer.current = setTimeout(() => {
        retractTimer.current = null
        void node.action()
      }, FLOW_RETRACT_MS)
      return
    }
    return node.action()
  }

  return <VStack spacing={0} frame={{ minWidth: 0, maxWidth: "infinity", alignment: "leading" }}>
    {/* Center-rooted curved Bezier fork connecting the top origin smoothly into each branch trunk */}
    <ZStack alignment="top" frame={{ minWidth: 0, maxWidth: "infinity", minHeight: forkHeight, maxHeight: forkHeight }}
      accessibilityHidden allowsHitTesting={false}>
      <PathShape stroke={forkStroke}
        frame={{ minWidth: 0, maxWidth: "infinity", minHeight: forkHeight, maxHeight: forkHeight }}
        opacity={0.86}
        trim={{ from: 0, to: revealed ? 1 : 0 }}
        animation={{ animation: forkAnim, value: revealed }}
        draw={(path, size) => {
          const midX = size.width / 2
          const leftX = 1.5
          if (columnCount > 1) {
            const rightX = (size.width + columnGap) / 2 + 1.5
            path.move({ x: midX, y: 0 })
            path.addCurve(
              { x: leftX, y: size.height },
              { x: midX, y: size.height * 0.52 },
              { x: leftX, y: size.height * 0.28 },
            )
            path.move({ x: midX, y: 0 })
            path.addCurve(
              { x: rightX, y: size.height },
              { x: midX, y: size.height * 0.52 },
              { x: rightX, y: size.height * 0.28 },
            )
          } else {
            path.move({ x: midX, y: 0 })
            path.addCurve(
              { x: leftX, y: size.height },
              { x: midX, y: size.height * 0.55 },
              { x: leftX, y: size.height * 0.25 },
            )
          }
        }} />
      <Circle fill={lineTone} frame={{ width: 5, height: 5 }} offset={{ x: 0, y: -1 }}
        opacity={revealed ? 0.92 : 0} scaleEffect={revealed ? 1 : 0.2}
        animation={{ animation: revealed ? Animation.spring({ duration: 0.28, bounce: 0.32 }) : Animation.easeIn(0.1).delay(0.1), value: revealed }} />
    </ZStack>
    <HStack spacing={columnGap} alignment="top" frame={{ minWidth: 0, maxWidth: "infinity", alignment: "topLeading" }}>
      {columns.map((column, index) => <VStack key={`flow-column-${index}`} spacing={0} alignment="leading"
        frame={{ minWidth: 0, maxWidth: "infinity", alignment: "topLeading" }}>
        {column.map((node, row) => <FlowBranchNode key={node.key} node={node} last={row === column.length - 1}
          column={index} row={row} columnCount={columnCount} revealed={revealed} lineTone={lineTone}
          onPress={handlePress(node)} />)}
      </VStack>)}
    </HStack>
  </VStack>
}
