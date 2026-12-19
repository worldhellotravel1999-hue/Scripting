import { Button, Circle, GeometryReader, HStack, Image, LazyVGrid, Rectangle, RoundedRectangle, ScrollView, Text, VStack, ZStack, useMemo, useState,
  type DynamicShapeStyle, type VirtualNode } from "scripting"
import { layout, matrixTones, palette, type MetricTone } from "./DashboardTheme"
import { brandImage, brandInitials, chinaDate, dailyModelMetrics, dailyUsage, type ModelTotal } from "./modelUsageVisuals"
import { relationPlot } from "./relationPlot"

export const valueText = (value: number | null, digits = 2) => value === null ? "—" :
  value !== 0 && Math.abs(value) < Math.pow(10, -digits) ? value.toExponential(2) : value.toLocaleString("zh-CN", { maximumFractionDigits: digits })
export const percent = (value: number | null) => value === null ? "—" : `${valueText(value * 100, 1)}%`

export function BrandMark({ row, size = 22 }: { row: ModelTotal; size?: number }) {
  const image = brandImage(row.id, row.name)
  // Keep the complete logo on opaque paper, including thin black artwork in dark mode.
  const inset = size >= 28 ? 6 : size >= 20 ? 2 : 1
  return <ZStack frame={{ width: size, height: size }} accessibilityHidden
    background={{ style: palette.logoPaper, shape: { type: "rect", cornerRadius: Math.max(2, size / 6) } }}>
    {image ? <Image image={image} renderingMode="original" resizable scaleToFit interpolation="high" antialiased
      frame={{ width: size - inset, height: size - inset }} />
      : <Text font={Math.max(7, size / 2.4)} fontWeight="semibold" foregroundStyle="#172124">{brandInitials(row.name)}</Text>}
  </ZStack>
}

const heatColors = [palette.well, palette.heat1, palette.heat2, palette.heat3, palette.heat4, palette.heat5]
const shortDate = (at: number) => chinaDate(at).slice(5).replace("-", "/")
const medalColors = [palette.rankGold, palette.rankSilver, palette.rankBronze]

function DailyLabel({ day, count, compact }: { day: number; count: number; compact: boolean }) {
  return <>
    <Text font="caption2" monospacedDigit foregroundStyle={palette.muted} lineLimit={1} minScaleFactor={0.7}>
      {compact ? chinaDate(day).slice(-2) : shortDate(day)}
    </Text>
    <Text font="caption" fontWeight="semibold" monospacedDigit foregroundStyle={palette.ink} contentTransition="numericText"
      animation={{ animation: Animation.easeOut(0.4), value: count }}>{count}</Text>
  </>
}

function TrendLine({ x1, y1, x2, y2, thickness = 1.5, color = palette.greenBright, opacity = 1 }: {
  x1: number; y1: number; x2: number; y2: number; thickness?: number; color?: DynamicShapeStyle; opacity?: number
}) {
  return <Rectangle fill={color} opacity={opacity} frame={{ width: Math.hypot(x2 - x1, y2 - y1), height: thickness }}
    rotationEffect={Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI}
    position={{ x: (x1 + x2) / 2, y: (y1 + y2) / 2 }} animation={{ animation: Animation.easeOut(0.45), value: `${x1}:${y1}:${x2}:${y2}` }}
    accessibilityHidden allowsHitTesting={false} />
}

function MetricBars({ series, tone }: { series: (number | null)[]; tone: MetricTone }) {
  const history = series.slice(0, -1).filter((value): value is number => value !== null)
  const historyMin = history.length ? Math.min(...history) : 0
  const historyMax = Math.max(0, ...history)
  const max = Math.max(historyMax, series[series.length - 1] ?? 0) || 1
  const plotWidth = 40
  const plotHeight = 16
  const bandHeight = Math.max(2, plotHeight * (historyMax - historyMin) / max)
  const bandTop = Math.min(plotHeight - bandHeight, plotHeight * (1 - historyMax / max))
  return <VStack alignment="trailing" spacing={1} accessibilityHidden>
    <ZStack alignment="bottom" frame={{ width: plotWidth, height: plotHeight }}>
      {history.length > 0 && <RoundedRectangle cornerRadius={3} fill={tone.band}
        frame={{ width: plotWidth, height: bandHeight }}
        position={{ x: plotWidth / 2, y: bandTop + bandHeight / 2 }} />}
      <Rectangle fill={palette.edgeStrong} opacity={0.6} frame={{ height: 0.5 }} />
      <HStack alignment="bottom" spacing={2}>
        {series.map((value, index) => {
          const current = index === series.length - 1
          const height = value === null ? 0 : Math.max(1.5, plotHeight * value / max)
          const frame = { width: 4, height }
          return value === null ? <Rectangle key={index} fill="clear" frame={frame} />
            : current ? <RoundedRectangle key={index} cornerRadius={1.5} fill={tone.band} frame={frame}
              stroke={{ shapeStyle: tone.ink, strokeStyle: { lineWidth: 0.85, dash: [1.5, 1.25] } }} />
            : <RoundedRectangle key={index} cornerRadius={1.5} fill={tone.color} opacity={0.82} frame={frame} />
        })}
      </HStack>
    </ZStack>
    <Text font={9} foregroundStyle={palette.muted}>{series.length === 1 ? "今日" : `近${series.length}日`}</Text>
  </VStack>
}

export function ModelMetricsMatrix({ row, activity }: { row: ModelTotal; activity: ReturnType<typeof dailyUsage> }) {
  const [revealed, setRevealed] = useState(false)
  const { daily, yesterday } = useMemo(() => dailyModelMetrics(activity, row.key), [activity, row.key])
  const metrics = [
    { key: "credits", label: "回传积分", icon: "arrow.up.right", tone: matrixTones.mint, value: valueText(row.credits, 4) },
    { key: "balance", label: "剩余积分", icon: "creditcard.fill", tone: matrixTones.blue, value: row.unlimited ? "不限量" : valueText(row.balance) },
    { key: "success", label: "成功率", icon: "checkmark", tone: matrixTones.teal, value: valueText(row.success === null ? null : row.success * 100, 1), unit: "%" },
    { key: "cache", label: "缓存命中率", icon: "bolt.fill", tone: matrixTones.pink, value: valueText(row.cache === null ? null : row.cache * 100, 1), unit: "%" },
    { key: "tokens", label: "Token 总量", icon: "number", tone: matrixTones.violet, value: valueText(row.tokens, 0) },
    { key: "latency", label: "平均生成耗时", icon: "clock.fill", tone: matrixTones.orange, value: valueText(row.latency, 0), unit: "ms" },
  ] as const
  return <VStack alignment="leading" spacing={7} padding={{ horizontal: 10, vertical: 10 }}
    frame={{ maxWidth: "infinity", alignment: "leading" }} background={{ style: palette.band, shape: { type: "rect", cornerRadius: layout.radius } }}
    onAppear={() => setRevealed(true)}>
    <HStack spacing={5}>
      <Image systemName="square.grid.3x3" font="caption2" foregroundStyle={palette.blue} accessibilityHidden />
      <Text font="caption2" fontWeight="semibold" foregroundStyle={palette.ink} accessibilityAddTraits="isHeader">模型指标矩阵</Text>
    </HStack>
    <VStack spacing={4} frame={{ maxWidth: "infinity" }}>
      {[0, 2, 4].map(start => <HStack key={start} spacing={4} frame={{ maxWidth: "infinity" }}>
        {metrics.slice(start, start + 2).map((metric, column) => {
          const { key, label, icon, tone, value } = metric
          const unit = "unit" in metric ? metric.unit : undefined
          const shownUnit = value === "—" ? undefined : unit
          const series = key === "balance" ? activity.balanceByModel.get(row.key) ?? activity.days.map(() => null)
            : daily.map(day => day?.[key] ?? null)
          const hasSeries = series.some(point => point !== null)
          const today = series[series.length - 1] ?? null
          const prior = key === "balance" ? null : yesterday?.[key] ?? null
          const formatPoint = unit === "%" ? percent : (point: number) => `${valueText(point, key === "credits" ? 4 : key === "balance" ? 2 : 0)}${unit === "ms" ? " ms" : ""}`
          const missing = key === "credits" ? row.missingCredits : key === "tokens" ? row.missingTokens : 0
          const currentDay = daily[daily.length - 1]
          const partialTrend = key === "credits" ? currentDay?.missingCredits || yesterday?.missingCredits
            : key === "tokens" ? currentDay?.missingTokens || yesterday?.missingTokens : false
          const comparison = !missing && !partialTrend && today !== null && prior !== null
            ? formatPoint(today) === formatPoint(prior) ? 0 : Math.sign(today - prior)
            : null
          const detail = missing ? (value === "—" ? "未收到用量" : `${missing} 次未回传`)
            : key === "balance" && value !== "—" ? "支持账号合计"
            : comparison === 1 ? "较昨同刻上升" : comparison === -1 ? "较昨同刻下降" : comparison === 0 ? "较昨同刻持平" : undefined
          const detailTone = comparison === 0 ? matrixTones.mint.ink : comparison !== null ? matrixTones.violet.ink : palette.muted
          const spokenTrend = series.flatMap((point, index) => point === null ? [] : [`${chinaDate(activity.days[index])} ${formatPoint(point)}`])
          return <VStack key={key} alignment="leading" spacing={2}
            padding={{ horizontal: 10, vertical: 4 }} frame={{ maxWidth: "infinity", minHeight: 58, alignment: "leading" }}
            background={{ style: tone.wash, shape: { type: "rect", cornerRadius: layout.smallRadius } }}
            opacity={revealed ? 1 : 0} offset={{ x: 0, y: revealed ? 0 : 7 }}
            animation={{ animation: Animation.easeOut(0.38).delay((start + column) * 0.44), value: revealed }}
            transition={Transition.opacity().combined(Transition.move("bottom")).animation(Animation.easeOut(0.34))}
            accessibilityElement="ignore" accessibilityLabel={`${row.name}，${label}，${value}${shownUnit === "ms" ? " ms" : shownUnit ?? ""}`}
            accessibilityValue={[detail, key === "latency" && row.latencySamples ? `${row.latencySamples} 次成功生成` : undefined,
              ...spokenTrend].filter(Boolean).join("，") || undefined}>
            <HStack spacing={5}>
              <ZStack frame={{ width: 14, height: 14 }} accessibilityHidden>
                <Circle fill={tone.ink} />
                <Image systemName={icon} font={8} fontWeight="bold" foregroundStyle={palette.band} />
              </ZStack>
              <Text font="caption2" fontWeight="semibold" foregroundStyle={palette.ink} lineLimit={1} minScaleFactor={0.8}>{label}</Text>
            </HStack>
            <HStack alignment="bottom" spacing={4} frame={{ maxWidth: "infinity", minHeight: 34, alignment: "topLeading" }}>
              <VStack alignment="leading" spacing={0} frame={{ maxWidth: "infinity", minHeight: 34, alignment: "topLeading" }}>
                <HStack alignment="firstTextBaseline" spacing={2}>
                  <Text font={19} fontWeight="bold" monospacedDigit foregroundStyle={palette.ink} lineLimit={1}
                    minScaleFactor={0.5} contentTransition="numericText"
                    animation={{ animation: Animation.easeOut(0.35), value }}>{value}</Text>
                  {shownUnit && <Text font={9} foregroundStyle={palette.muted} fixedSize>{shownUnit}</Text>}
                </HStack>
                {!!detail && <HStack spacing={2} foregroundStyle={detailTone}>
                  {comparison !== null && <Image systemName={comparison === 1 ? "arrow.up.circle.fill" : comparison === -1 ? "arrow.down.circle.fill" : "equal.circle.fill"}
                    font={8} accessibilityHidden />}
                  <Text font={9} fontWeight="medium" lineLimit={1} minScaleFactor={0.75}>{detail}</Text>
                </HStack>}
              </VStack>
              {(hasSeries || key === "balance") && <MetricBars series={series} tone={tone} />}
            </HStack>
          </VStack>
        })}
      </HStack>)}
    </VStack>
  </VStack>
}

export function Heatmap({ rows, activity, trailing }: {
  rows: ModelTotal[]; activity: ReturnType<typeof dailyUsage>; trailing?: VirtualNode
}) {
  const [showAll, setShowAll] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [progress, setProgress] = useState(0)
  function revealCharts() {
    try { void withAnimation(Animation.easeOut(0.6), () => setProgress(1)).catch(() => setProgress(1)) }
    catch { setProgress(1) }
  }
  const { days, counts, totals, maxCount } = activity
  const toggleModel = (key: string, active: boolean) => {
    const next = active ? null : key
    const change = () => { setSelected(next) }
    try { void withAnimation(Animation.easeOut(0.42), change).catch(change) }
    catch { change() }
  }
  const toggleAll = () => {
    const next = !showAll
    const change = () => { setShowAll(next) }
    try { void withAnimation(Animation.easeOut(0.32), change).catch(change) }
    catch { change() }
  }
  const visible = showAll ? rows : rows.slice(0, 5)
  const zeroCounts = days.map(() => 0)
  const period = days.length === 1 ? shortDate(days[0]) : `${shortDate(days[0])} 至 ${shortDate(days[days.length - 1])}`
  const hasOlderRequests = rows.reduce((sum, row) => sum + row.requests, 0) > totals.reduce((sum, count) => sum + count, 0)
  return <VStack alignment="leading" spacing={layout.reportGap} frame={{ maxWidth: "infinity", alignment: "leading" }}
    onAppear={revealCharts}
    onDisappear={() => {
      setSelected(null)
      setProgress(0)
    }}>
    {!!rows.length && <CompactRelation rows={rows} progress={progress} trailing={trailing} />}
    <VStack alignment="leading" spacing={4} padding={{ horizontal: 10, vertical: 8 }}
      frame={{ maxWidth: "infinity", alignment: "leading" }} background={{ style: palette.band, shape: { type: "rect", cornerRadius: layout.radius } }}>
      <HStack spacing={4}>
        <Text font="caption2" fontWeight="semibold" foregroundStyle={palette.ink} accessibilityAddTraits="isHeader" frame={{ maxWidth: "infinity", alignment: "leading" }}>每日合计</Text>
        <Text font="caption2" monospacedDigit foregroundStyle={palette.muted} lineLimit={1} minScaleFactor={0.75}>{`${period} · 北京时间`}</Text>
      </HStack>
      <VStack frame={{ height: 34 }} accessibilityElement="ignore"
        accessibilityLabel={`每日请求趋势，${days.map((day, index) => `${chinaDate(day)} ${totals[index]} 次`).join("，")}`}>
        <GeometryReader>{({ size }) => {
          const gap = 3
          const cell = Math.max(1, (size.width - gap * (days.length - 1)) / days.length)
          const x = (index: number) => index * (cell + gap) + cell / 2
          const max = Math.max(1, ...totals)
          const y = (index: number) => 29 - 23 * totals[index] / max
          return <ZStack alignment="topLeading" frame={{ width: size.width, height: 34 }} accessibilityHidden
            opacity={0.35 + progress * 0.65} scaleEffect={{ x: 1, y: 0.35 + progress * 0.65, anchor: "bottom" }}
            animation={{ animation: Animation.easeOut(0.6), value: progress }}>
            <Rectangle fill={palette.edge} frame={{ width: size.width, height: 0.7 }} position={{ x: size.width / 2, y: 29 }} />
            {days.slice(1).map((day, index) => <TrendLine key={`line-${day}`} x1={x(index)} y1={y(index)} x2={x(index + 1)} y2={y(index + 1)} />)}
            {days.map((day, index) => <RoundedRectangle key={`point-${day}`} cornerRadius={2} fill={palette.greenBright}
              frame={{ width: 5, height: 5 }} position={{ x: x(index), y: y(index) }}
              animation={{ animation: Animation.easeOut(0.45), value: y(index) }} />)}
          </ZStack>
        }}</GeometryReader>
      </VStack>
      <HStack spacing={3}>
        {days.map((day, index) => <VStack key={day} spacing={2} frame={{ maxWidth: "infinity" }} accessibilityElement="ignore"
          accessibilityLabel={`${chinaDate(day)}，${totals[index]} 次请求`}>
          <DailyLabel day={day} count={totals[index]} compact={days.length > 4} />
        </VStack>)}
      </HStack>
    </VStack>
    <DailyBars days={days} totals={totals} progress={progress} />
    {hasOlderRequests && <Text font="caption2" foregroundStyle={palette.muted}>含每日图时段以外的请求</Text>}
    {visible.map((row, index) => {
      const dailyCounts = counts.get(row.key) ?? zeroCounts
      const active = selected === row.key
      const rowDelay = 0.08 + Math.min(index, 8) * 0.05
      return <VStack key={row.key} alignment="leading" spacing={4} padding={{ vertical: 2 }}
        opacity={progress} offset={{ x: 0, y: (1 - progress) * 10 }}
        animation={{ animation: Animation.spring({ duration: 0.5, bounce: 0.1 }).delay(rowDelay), value: progress }}
        transition={Transition.opacity().combined(Transition.move("bottom")).animation(Animation.easeOut(0.28))}>
        <Button buttonStyle="plain" accessibilityLabel={`第 ${index + 1} 名，${row.name}，所选时段 ${valueText(row.requests, 0)} 次请求`}
          accessibilityValue={active ? "已展开" : "已收起"} accessibilityHint="查看模型明细" action={() => toggleModel(row.key, active)}>
          <HStack spacing={8} frame={{ minHeight: layout.hitTarget }} contentShape="rect">
            <Text font="footnote" fontWeight="semibold" monospacedDigit lineLimit={1} minScaleFactor={0.65}
              foregroundStyle={index < 3 ? palette.medalInk : palette.ink} frame={{ width: 24, height: 24 }}
              background={{ style: medalColors[index] ?? palette.well, shape: { type: "rect", cornerRadius: layout.smallRadius } }}
              scaleEffect={0.74 + progress * 0.26}
              animation={{ animation: Animation.spring({ duration: 0.46, bounce: 0.24 }).delay(rowDelay), value: progress }}>{index + 1}</Text>
            <BrandMark row={row} size={24} />
            <Text font="subheadline" fontWeight="medium" foregroundStyle={palette.ink} lineLimit={2}
              frame={{ maxWidth: "infinity", alignment: "leading" }}>{row.name}</Text>
            <Text font="subheadline" fontWeight="semibold" monospacedDigit foregroundStyle={palette.ink} contentTransition="numericText"
              animation={{ animation: Animation.spring({ duration: 0.45, bounce: 0.15 }), value: row.requests }}>{valueText(row.requests, 0)}</Text>
            <Text font="caption2" foregroundStyle={palette.muted}>次</Text>
            <Image systemName="chevron.down" font="caption2" fontWeight="semibold" foregroundStyle={palette.muted} accessibilityHidden
              rotationEffect={active ? 180 : 0} animation={{ animation: Animation.easeOut(0.26), value: active }} />
          </HStack>
        </Button>
        <HStack spacing={3} padding={{ horizontal: 10 }}>
          {dailyCounts.map((count, dayIndex) => {
            const level = maxCount === 0 ? 0 : Math.ceil((heatColors.length - 1) * count / maxCount)
            const cellDelay = 0.1 + Math.min(index, 8) * 0.04 + dayIndex * 0.015
            return <ZStack key={days[dayIndex]} frame={{ maxWidth: "infinity", height: 18 }}
              accessibilityElement="ignore" accessibilityLabel={`${row.name}，${chinaDate(days[dayIndex])}，${count} 次`}>
              <RoundedRectangle cornerRadius={3} fill={heatColors[level]} opacity={0.3 + progress * 0.7}
                scaleEffect={{ x: 0.55 + progress * 0.45, y: 0.55 + progress * 0.45 }}
                animation={{ animation: Animation.easeOut(0.4).delay(cellDelay), value: `${level}:${progress}:${count}` }} />
              {count > 0 && <Text font="caption2" fontWeight="medium" monospacedDigit lineLimit={1} minScaleFactor={0.8}
                foregroundStyle={level >= 4 ? palette.heatOnStrong : palette.ink} contentTransition="numericText"
                opacity={progress}
                animation={{ animation: Animation.easeOut(0.32).delay(cellDelay + 0.05), value: `${count}:${progress}` }}>{count}</Text>}
            </ZStack>
          })}
        </HStack>
        {active && <VStack alignment="leading" spacing={8} padding={{ top: 4 }} frame={{ maxWidth: "infinity", alignment: "leading" }}
          transition={Transition.opacity().combined(Transition.move("top")).animation(Animation.easeOut(0.3))}>
          <ModelMetricsMatrix key={row.key} row={row} activity={activity} />
        </VStack>}
      </VStack>
    })}
    {!!rows.length && <HStack spacing={5} accessibilityElement="combine" opacity={0.3 + progress * 0.7}
      animation={{ animation: Animation.easeOut(0.5).delay(0.25), value: progress }}>
      <Text font="caption2" foregroundStyle={palette.muted} frame={{ maxWidth: "infinity", alignment: "leading" }}>{`每日请求强度 · ${period}`}</Text>
      <Text font="caption2" monospacedDigit foregroundStyle={palette.muted}>0</Text>
      <HStack spacing={2} accessibilityHidden>{heatColors.map((color, index) => <RoundedRectangle key={index} cornerRadius={2}
        fill={color} frame={{ width: 10, height: 8 }} />)}</HStack>
      <Text font="caption2" monospacedDigit foregroundStyle={palette.muted}>{`${maxCount} 次`}</Text>
    </HStack>}
    {rows.length > 5 && <Button buttonStyle="plain" accessibilityLabel={showAll ? "只看前 5 名" : `展开全部 ${rows.length} 个模型`}
      action={toggleAll}>
      <HStack spacing={5} frame={{ maxWidth: "infinity", minHeight: layout.hitTarget }} contentShape="rect" foregroundStyle={palette.green}>
        <Text font="caption2" fontWeight="medium">{showAll ? "收起" : `全部 ${rows.length} 个`}</Text>
        <Image systemName="chevron.down" font="caption2" rotationEffect={showAll ? 180 : 0}
          animation={{ animation: Animation.easeOut(0.26), value: showAll }} accessibilityHidden />
      </HStack>
    </Button>}
  </VStack>
}

const modelColors = [palette.greenBright, palette.chartBlue, palette.orange, palette.red, matrixTones.violet.ink,
  matrixTones.teal.ink, matrixTones.pink.ink, matrixTones.blue.ink, matrixTones.orange.ink, palette.green]
const modelColor = (index: number) => modelColors[index % modelColors.length]

function DistributionCount({ value }: { value: number }) {
  return <Text font="caption" fontWeight="semibold" monospacedDigit foregroundStyle={palette.ink} lineLimit={1}
    layoutPriority={1} minScaleFactor={0.75} contentTransition="numericText" animation={{ animation: Animation.easeOut(0.28), value }}
    transition={Transition.opacity()}>{valueText(value, 0)}</Text>
}

function RequestDistribution({ rows, total, progress, showStats }: {
  rows: ModelTotal[]; total: number; progress: number; showStats: boolean
}) {
  return <VStack alignment="leading" spacing={4} frame={{ maxWidth: "infinity" }} fixedSize={{ horizontal: false, vertical: true }}>
    <HStack spacing={6}>
      <Text font="caption2" foregroundStyle={palette.muted} fixedSize>请求分布</Text>
      <VStack frame={{ maxWidth: "infinity", height: 6 }} background={{ style: palette.edge, shape: { type: "rect", cornerRadius: 3 } }}>
        <GeometryReader>{({ size }) => {
          const gap = rows.length * 3 <= size.width ? 1 : 0
          const available = Math.max(0, size.width - gap * Math.max(0, rows.length - 1))
          return <HStack spacing={gap} frame={{ width: size.width, height: 6, alignment: "leading" }}
            scaleEffect={{ x: progress, y: 1, anchor: "leading" }} animation={{ animation: Animation.easeOut(0.5), value: progress }}>
            {rows.map((segment, index) => <RoundedRectangle key={segment.key} cornerRadius={2.5}
              fill={modelColor(index)} frame={{ width: available * segment.requests / Math.max(1, total), height: 6 }}
              animation={{ animation: Animation.easeOut(0.35), value: `${segment.key}:${available}:${segment.requests}:${total}` }} />)}
          </HStack>
        }}</GeometryReader>
      </VStack>
      {showStats && <DistributionCount value={total} />}
    </HStack>
    <HStack alignment="top" spacing={6} frame={{ maxWidth: "infinity", alignment: "leading" }}>
      <Text font="caption2" foregroundStyle={palette.muted} frame={{ minHeight: 16 }} fixedSize>使用模型</Text>
      {/* Two 14 pt rows, a 4 pt gap and 1 pt of padding at each edge. */}
      <ScrollView axes="vertical" frame={{ maxWidth: "infinity", minHeight: 16, maxHeight: 34 }}
        scrollBounceBehavior="basedOnSize" scrollIndicator="automatic">
        <LazyVGrid columns={[{ size: { type: "adaptive", min: 23 }, spacing: 4, alignment: "leading" }]}
          alignment="leading" spacing={4} padding={{ vertical: 1, trailing: 4 }} frame={{ maxWidth: "infinity", alignment: "leading" }}>
          {rows.map((row, index) => <HStack key={row.key} spacing={3}>
            <Circle fill={modelColor(index)} frame={{ width: 4, height: 4 }} />
            <BrandMark row={row} size={14} />
          </HStack>)}
        </LazyVGrid>
      </ScrollView>
      <HStack spacing={6} frame={{ minHeight: 16 }} fixedSize>
        {showStats && <DistributionCount value={rows.length} />}
        <Image systemName={showStats ? "chevron.up" : "chevron.down"} font="caption2" foregroundStyle={palette.blue} />
      </HStack>
    </HStack>
  </VStack>
}

const relationGreen: DynamicShapeStyle = { light: "#47B65A", dark: "#83D991" }

function RelationCanvas({ rows, progress }: { rows: ModelTotal[]; progress: number }) {
  return <GeometryReader>{({ size }) => {
    const plot = relationPlot(rows, size.width)
    const { width, left, top, bottom, axisY, missingY, dot, plotWidth, scale, markers, segments } = plot
    const displaced = markers.filter(marker => Math.hypot(marker.center.x - marker.anchor.x, marker.center.y - marker.anchor.y) > 1)
    const xTicks = [...new Set([0, Math.floor(scale.maxRequests / 2), scale.maxRequests])]
    return <ScrollView axes="vertical" scrollBounceBehavior="basedOnSize" scrollIndicator="automatic"
      defaultScrollAnchor={scale.measured ? "top" : "bottom"}>
      <ZStack alignment="topLeading" frame={{ width, height: plot.height }} accessibilityHidden>
        {[0, 0.5, 1].map(fraction => {
          const y = bottom - fraction * (bottom - top)
          return <Rectangle key={`grid-${fraction}`} fill={fraction === 0 ? palette.edgeStrong : palette.edge}
            frame={{ width: plotWidth, height: 0.7 }} position={{ x: left + plotWidth / 2, y }} />
        })}
        {(scale.maxCredits > 0 ? [0, 0.5, 1] : [0]).map(fraction => <Text key={`credits-${fraction}`}
          font={9} monospacedDigit foregroundStyle={palette.muted} lineLimit={1} minScaleFactor={0.65}
          frame={{ width: left - 10, alignment: "trailing" }} position={{ x: (left - 10) / 2, y: bottom - fraction * (bottom - top) }}>
          {valueText(fraction * scale.maxCredits, 2)}
        </Text>)}
        {xTicks.map(value => <Text key={`requests-${value}`} font={9} monospacedDigit foregroundStyle={palette.muted}
          position={{ x: left + plotWidth * value / scale.maxRequests, y: axisY }}>{valueText(value, 0)}</Text>)}
        {markers.some(marker => marker.missing) && <Text font={9} foregroundStyle={palette.muted} lineLimit={1}
          frame={{ width: left - 10, alignment: "trailing" }} position={{ x: (left - 10) / 2, y: missingY }}>未回传</Text>}
        {segments.map(segment => <TrendLine key={`series-${segment.key}`} x1={segment.from.x} y1={segment.from.y}
          x2={segment.to.x} y2={segment.to.y} thickness={2.2} color={relationGreen} opacity={progress} />)}
        {displaced.map(marker => <TrendLine key={`leader-${marker.key}`} x1={marker.anchor.x} y1={marker.anchor.y}
          x2={marker.center.x} y2={marker.center.y} thickness={0.8} color={relationGreen} opacity={progress * 0.65} />)}
        {displaced.map(marker => <Circle key={`sample-${marker.key}`} fill={marker.missing ? palette.edgeStrong : relationGreen}
          frame={{ width: 3.5, height: 3.5 }} position={marker.anchor} />)}
        {markers.map(marker => <ZStack key={`model-${marker.key}`} frame={{ width: dot, height: dot }}
          opacity={marker.missing ? 0.6 : 1} scaleEffect={0.85 + progress * 0.15} position={marker.center}
          animation={{ animation: Animation.easeOut(0.45), value: progress }}>
          <RoundedRectangle cornerRadius={5} fill={palette.logoPaper}
            stroke={{ shapeStyle: marker.missing ? palette.edgeStrong : relationGreen,
              strokeStyle: { lineWidth: 1.6, dash: marker.missing ? [3, 2] : undefined } }} />
          <BrandMark row={marker.row} size={dot - 4} />
        </ZStack>)}
      </ZStack>
    </ScrollView>
  }}</GeometryReader>
}

export function CompactRelation({ rows, progress, trailing }: {
  rows: ModelTotal[]; progress: number; trailing?: VirtualNode
}) {
  const [showStats, setShowStats] = useState(false)
  const { requestCount, hasMarkers, accessibleSummary } = useMemo(() => {
    const count = rows.reduce((sum, row) => sum + row.requests, 0)
    const activeRows = rows.filter(row => row.requests > 0)
    const plotSummary = activeRows.map(row => `${row.name}，${row.requests} 次请求，` +
      (row.credits === null ? "未回传积分" : `回传积分 ${valueText(row.credits, 4)}`) +
      (row.missingCredits ? `，${row.missingCredits} 次未回传` : "")).join("；")
    return {
      requestCount: count,
      hasMarkers: activeRows.length > 0,
      accessibleSummary: `请求与积分图表，${count} 次请求，${rows.length} 个模型${plotSummary ? `；${plotSummary}` : ""}`,
    }
  }, [rows])
  if (!rows.length) return null
  const toggleStats = () => {
    const next = !showStats
    const update = () => { setShowStats(next) }
    try { void withAnimation(Animation.easeOut(0.25), update).catch(update) }
    catch { update() }
  }
  return <VStack alignment="leading" spacing={4} padding={{ horizontal: 8, vertical: 4 }}
    frame={{ maxWidth: "infinity", alignment: "leading" }} background={{ style: palette.blueWash, shape: { type: "rect", cornerRadius: layout.radius } }}>
    <HStack spacing={8} frame={{ maxWidth: "infinity", alignment: "leading" }}>
      <HStack spacing={5} frame={{ maxWidth: "infinity", alignment: "leading" }}>
        <Image systemName="chart.xyaxis.line" font="caption2" foregroundStyle={palette.blue} accessibilityHidden />
        <Text font="caption2" fontWeight="semibold" foregroundStyle={palette.ink} accessibilityAddTraits="isHeader">请求与积分</Text>
      </HStack>
      {trailing}
    </HStack>
    <VStack alignment="leading" spacing={2} padding={{ horizontal: 5, vertical: 3 }}
      frame={{ maxWidth: "infinity", alignment: "leading" }}
      background={{ style: palette.band, shape: { type: "rect", cornerRadius: layout.smallRadius } }}>
      {rows.length > 0 && <VStack alignment="leading" spacing={2} frame={hasMarkers ? { height: 168 } : { minHeight: layout.hitTarget }}
        contentShape="rect" onTapGesture={toggleStats} accessibilityElement="ignore" accessibilityAddTraits="isButton"
        accessibilityLabel={accessibleSummary} accessibilityValue={showStats ? "已显示具体统计" : "图表模式"}
        accessibilityHint="切换图表中的请求次数和模型数量" accessibilityAction={toggleStats}>
        {hasMarkers && <RelationCanvas rows={rows} progress={progress} />}
        {hasMarkers && <HStack spacing={4}>
          <Text font="caption2" foregroundStyle={palette.muted} frame={{ maxWidth: "infinity", alignment: "leading" }}>回传积分 ↑</Text>
          <Text font="caption2" foregroundStyle={palette.muted}>请求次数 →</Text>
        </HStack>}
        <RequestDistribution rows={rows} total={requestCount} progress={progress} showStats={showStats} />
      </VStack>}
    </VStack>
  </VStack>
}

function DailyBars({ days, totals, progress, trailing }: {
  days: number[]; totals: number[]; progress: number; trailing?: VirtualNode
}) {
  const max = Math.max(1, ...totals)
  return <VStack alignment="leading" spacing={6} padding={{ horizontal: 10, vertical: 8 }}
    frame={{ maxWidth: "infinity", alignment: "leading" }} background={{ style: palette.orangeWash, shape: { type: "rect", cornerRadius: layout.radius } }}>
    <HStack spacing={8} frame={{ maxWidth: "infinity", alignment: "leading" }}>
      <VStack alignment="leading" spacing={3} frame={{ maxWidth: "infinity", alignment: "leading" }}>
        <HStack spacing={5}>
          <Text font="caption2" fontWeight="semibold" foregroundStyle={palette.ink} accessibilityAddTraits="isHeader">每日请求柱状图</Text>
        </HStack>
      </VStack>
      {trailing}
    </HStack>
    <HStack spacing={3}>
      {days.map((day, index) => {
        const delay = index * 0.045
        return <VStack key={day} spacing={2} frame={{ maxWidth: "infinity" }} accessibilityElement="ignore"
          accessibilityLabel={`${chinaDate(day)}，${totals[index]} 次请求`}>
          <ZStack alignment="bottom" frame={{ maxWidth: "infinity", height: 34 }} accessibilityHidden>
            <RoundedRectangle cornerRadius={3} fill={palette.well} frame={{ width: 14, height: 34 }}
              opacity={progress} animation={{ animation: Animation.easeOut(0.32).delay(delay), value: progress }} />
            {totals[index] > 0 && <RoundedRectangle cornerRadius={3} fill={palette.chartBlue}
              frame={{ width: 14, height: Math.max(2, 34 * totals[index] / max) }}
              scaleEffect={{ x: 1, y: 0.04 + progress * 0.96, anchor: "bottom" }}
              animation={{ animation: Animation.spring({ duration: 0.62, bounce: 0.16 }).delay(delay), value: `${totals[index]}:${max}:${progress}` }} />}
          </ZStack>
          <DailyLabel day={day} count={totals[index]} compact={days.length > 4} />
        </VStack>
      })}
    </HStack>
  </VStack>
}
