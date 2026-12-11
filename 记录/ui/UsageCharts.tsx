import { Button, Circle, GeometryReader, HStack, Image, Rectangle, RoundedRectangle, Text, VStack, ZStack, useState,
  type Color, type DynamicShapeStyle, type VirtualNode } from "scripting"
import { layout, palette } from "./DashboardTheme"
import { brandImage, brandInitials, chinaDate, dailyModelMetrics, dailyUsage, relationPosition, type ModelTotal } from "./modelUsageVisuals"

export const valueText = (value: number | null, digits = 2) => value === null ? "—" :
  value !== 0 && Math.abs(value) < Math.pow(10, -digits) ? value.toExponential(2) : value.toLocaleString("zh-CN", { maximumFractionDigits: digits })
export const percent = (value: number | null) => value === null ? "—" : `${valueText(value * 100, 1)}%`

export function BrandMark({ row, size = 22 }: { row: ModelTotal; size?: number }) {
  const image = brandImage(row.id, row.name)
  return <ZStack frame={{ width: size, height: size }} accessibilityHidden>
    {image ? <Image image={image} renderingMode="original" resizable scaleToFit frame={{ width: size - 4, height: size - 4 }}
      background={{ style: palette.logoPaper, shape: { type: "rect", cornerRadius: 3 } }} />
      : <Text font={Math.max(7, size / 2.4)} fontWeight="semibold" foregroundStyle={palette.muted}>{brandInitials(row.name)}</Text>}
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

function TrendLine({ x1, y1, x2, y2 }: { x1: number; y1: number; x2: number; y2: number }) {
  return <Rectangle fill={palette.greenBright} frame={{ width: Math.hypot(x2 - x1, y2 - y1), height: 1.5 }}
    rotationEffect={Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI}
    position={{ x: (x1 + x2) / 2, y: (y1 + y2) / 2 }} animation={{ animation: Animation.easeOut(0.45), value: `${x1}:${y1}:${x2}:${y2}` }}
    accessibilityHidden allowsHitTesting={false} />
}

function metricTone(light: Color, dark: Color, lightInk: Color, darkInk: Color) {
  return {
    color: { light, dark }, ink: { light: lightInk, dark: darkInk },
    wash: { light: { color: light, opacity: 0.09 }, dark: { color: dark, opacity: 0.12 } },
    band: { light: { color: light, opacity: 0.16 }, dark: { color: dark, opacity: 0.22 } },
  } satisfies Record<string, DynamicShapeStyle>
}

const matrixTones = {
  mint: metricTone("#009A72", "#49D9AB", "#007456", "#7DECC7"),
  blue: metricTone("#2276EB", "#65ABFF", "#195BB6", "#9AC8FF"),
  teal: metricTone("#009CAD", "#48D6DD", "#00707C", "#7AE9EF"),
  pink: metricTone("#EE427D", "#FF79A7", "#B62256", "#FF9EBE"),
  violet: metricTone("#7554E6", "#AC97FF", "#5939B7", "#C7B6FF"),
  orange: metricTone("#E77B21", "#FFAF61", "#AB4D08", "#FFC58D"),
}

function MetricBars({ series, tone }: { series: (number | null)[]; tone: ReturnType<typeof metricTone> }) {
  const history = series.slice(0, -1).filter((value): value is number => value !== null)
  const historyMin = Math.min(...history)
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
  const { daily, yesterday } = dailyModelMetrics(activity, row.key)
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

export function Heatmap({ rows, activity }: { rows: ModelTotal[]; activity: ReturnType<typeof dailyUsage> }) {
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
  const visible = showAll ? rows : rows.slice(0, 5)
  const zeroCounts = days.map(() => 0)
  const period = days.length === 1 ? shortDate(days[0]) : `${shortDate(days[0])} 至 ${shortDate(days[days.length - 1])}`
  const hasOlderRequests = rows.reduce((sum, row) => sum + row.requests, 0) > totals.reduce((sum, count) => sum + count, 0)
  return <VStack alignment="leading" spacing={10} frame={{ maxWidth: "infinity", alignment: "leading" }}
    onAppear={revealCharts}
    onDisappear={() => {
      setSelected(null)
      setProgress(0)
    }}>
    <CompactRelation rows={rows} progress={progress} />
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
    <HStack spacing={5}>
      <Image systemName="chart.bar.xaxis" font="caption2" foregroundStyle={palette.green} accessibilityHidden />
      <Text font="caption2" fontWeight="semibold" foregroundStyle={palette.ink} accessibilityAddTraits="isHeader">模型排行</Text>
      {hasOlderRequests && <Text font="caption2" foregroundStyle={palette.muted}>含每日图时段以外的请求</Text>}
    </HStack>
    {visible.map((row, index) => {
      const dailyCounts = counts.get(row.key) ?? zeroCounts
      const active = selected === row.key
      return <VStack key={row.key} alignment="leading" spacing={4} padding={{ vertical: 2 }}>
        <Button buttonStyle="plain" accessibilityLabel={`第 ${index + 1} 名，${row.name}，所选时段 ${valueText(row.requests, 0)} 次请求`}
          accessibilityValue={active ? "已展开" : "已收起"} accessibilityHint="查看模型明细" action={() => toggleModel(row.key, active)}>
          <HStack spacing={8} frame={{ minHeight: layout.hitTarget }} contentShape="rect">
            <Text font="footnote" fontWeight="semibold" monospacedDigit foregroundStyle={index < 3 ? palette.medalInk : palette.muted}
              frame={{ width: 24, height: 24 }} background={index < 3 ? { style: medalColors[index], shape: { type: "rect", cornerRadius: layout.smallRadius } } : undefined}>{index + 1}</Text>
            <BrandMark row={row} size={24} />
            <Text font="subheadline" fontWeight="medium" foregroundStyle={palette.ink} lineLimit={2}
              frame={{ maxWidth: "infinity", alignment: "leading" }}>{row.name}</Text>
            <Text font="subheadline" fontWeight="semibold" monospacedDigit foregroundStyle={palette.ink} contentTransition="numericText"
              animation={{ animation: Animation.spring({ duration: 0.45, bounce: 0.15 }), value: row.requests }}>{valueText(row.requests, 0)}</Text>
            <Text font="caption2" foregroundStyle={palette.muted}>次</Text>
            <Image systemName={active ? "chevron.up" : "chevron.down"} font="caption2" fontWeight="semibold" foregroundStyle={palette.muted} accessibilityHidden />
          </HStack>
        </Button>
        <HStack spacing={3} padding={{ horizontal: 10 }}>
          {dailyCounts.map((count, dayIndex) => {
            const level = maxCount === 0 ? 0 : Math.ceil((heatColors.length - 1) * count / maxCount)
            return <ZStack key={days[dayIndex]} frame={{ maxWidth: "infinity", height: 18 }}
              accessibilityElement="ignore" accessibilityLabel={`${row.name}，${chinaDate(days[dayIndex])}，${count} 次`}>
              <RoundedRectangle cornerRadius={3} fill={heatColors[level]} opacity={0.45 + progress * 0.55}
                animation={{ animation: Animation.easeOut(0.45), value: `${level}:${progress}` }} />
              {count > 0 && <Text font="caption2" fontWeight="medium" monospacedDigit lineLimit={1} minScaleFactor={0.8}
                foregroundStyle={level >= 4 ? palette.heatOnStrong : palette.ink} contentTransition="numericText"
                animation={{ animation: Animation.easeOut(0.35), value: count }}>{count}</Text>}
            </ZStack>
          })}
        </HStack>
        {active && <VStack alignment="leading" spacing={8} padding={{ top: 4 }} frame={{ maxWidth: "infinity", alignment: "leading" }}>
          <ModelMetricsMatrix key={row.key} row={row} activity={activity} />
        </VStack>}
      </VStack>
    })}
    <HStack spacing={5} accessibilityElement="combine">
      <Text font="caption2" foregroundStyle={palette.muted} frame={{ maxWidth: "infinity", alignment: "leading" }}>{`每日请求强度 · ${period}`}</Text>
      <Text font="caption2" monospacedDigit foregroundStyle={palette.muted}>0</Text>
      <HStack spacing={2} accessibilityHidden>{heatColors.map((color, index) => <RoundedRectangle key={index} cornerRadius={2}
        fill={color} frame={{ width: 10, height: 8 }} />)}</HStack>
      <Text font="caption2" monospacedDigit foregroundStyle={palette.muted}>{`${maxCount} 次`}</Text>
    </HStack>
    {rows.length > 5 && <Button buttonStyle="plain" accessibilityLabel={showAll ? "只看前 5 名" : `展开全部 ${rows.length} 个模型`}
      action={() => setShowAll(!showAll)}>
      <HStack spacing={5} frame={{ maxWidth: "infinity", minHeight: layout.hitTarget }} contentShape="rect" foregroundStyle={palette.green}>
        <Text font="caption2" fontWeight="medium">{showAll ? "收起" : `全部 ${rows.length} 个`}</Text>
        <Image systemName={showAll ? "chevron.up" : "chevron.down"} font="caption2" accessibilityHidden />
      </HStack>
    </Button>}
  </VStack>
}

const modelColors = [palette.greenBright, palette.chartBlue, palette.orange, palette.edgeStrong]

function DistributionCount({ value }: { value: number }) {
  return <Text font="caption" fontWeight="semibold" monospacedDigit foregroundStyle={palette.ink} lineLimit={1}
    contentTransition="numericText" animation={{ animation: Animation.easeOut(0.28), value }}
    transition={Transition.opacity()}>{valueText(value, 0)}</Text>
}

function RequestDistribution({ rows, total, progress, showStats }: {
  rows: ModelTotal[]; total: number; progress: number; showStats: boolean
}) {
  const models = rows.slice(0, 3)
  const segments = models.map(row => ({ key: row.key, requests: row.requests }))
  if (rows.length > models.length) {
    segments.push({ key: "other-models", requests: total - models.reduce((sum, row) => sum + row.requests, 0) })
  }
  return <VStack alignment="leading" spacing={5} frame={{ maxWidth: "infinity" }} accessibilityHidden>
    <HStack spacing={6}>
      <Text font="caption2" foregroundStyle={palette.muted}>请求分布</Text>
      <VStack frame={{ maxWidth: "infinity", height: 7 }} background={{ style: palette.edge, shape: { type: "rect", cornerRadius: 4 } }}>
        <GeometryReader>{({ size }) => {
          const gap = 1
          const available = Math.max(0, size.width - gap * Math.max(0, segments.length - 1))
          return <HStack spacing={gap} frame={{ width: size.width, height: 7, alignment: "leading" }}
            scaleEffect={{ x: progress, y: 1, anchor: "leading" }} animation={{ animation: Animation.easeOut(0.5), value: progress }}>
            {segments.map((segment, index) => <RoundedRectangle key={index} cornerRadius={3}
              fill={modelColors[index]} frame={{ width: available * segment.requests / Math.max(1, total), height: 7 }}
              animation={{ animation: Animation.easeOut(0.35), value: `${segment.key}:${available}:${segment.requests}:${total}` }} />)}
          </HStack>
        }}</GeometryReader>
      </VStack>
      {showStats && <DistributionCount value={total} />}
    </HStack>
    <HStack spacing={6} frame={{ maxWidth: "infinity", alignment: "leading" }}>
      <Text font="caption2" foregroundStyle={palette.muted}>使用模型</Text>
      <HStack spacing={4} frame={{ maxWidth: "infinity", alignment: "leading" }}>
        {models.map((row, index) => <HStack key={row.key} spacing={2}>
          <Circle fill={modelColors[index]} frame={{ width: 4, height: 4 }} />
          <ZStack frame={{ width: 18, height: 18 }} background={{ style: palette.logoPaper, shape: { type: "rect", cornerRadius: 4 } }}>
            <BrandMark row={row} size={16} />
          </ZStack>
        </HStack>)}
        {rows.length > models.length && <HStack spacing={2}>
          <Circle fill={modelColors[3]} frame={{ width: 4, height: 4 }} />
          <Image systemName="ellipsis" font="caption2" foregroundStyle={palette.muted} />
        </HStack>}
      </HStack>
      {showStats && <DistributionCount value={rows.length} />}
      <Image systemName={showStats ? "chevron.up" : "chevron.down"} font="caption2" foregroundStyle={palette.blue} />
    </HStack>
  </VStack>
}

export function CompactRelation({ rows, progress, empty }: {
  rows: ModelTotal[]; progress: number; empty?: VirtualNode
}) {
  const known = rows.filter(row => row.credits !== null)
  const [showStats, setShowStats] = useState(false)
  const requestCount = rows.reduce((sum, row) => sum + row.requests, 0)
  const maxRequests = Math.max(1, ...rows.map(row => row.requests))
  const maxCredits = Math.max(0, ...known.map(row => row.credits!))
  const markers = new Map<string, { row: ModelTotal; x: number; y: number; count: number }>()
  for (const row of known) {
    const { x, y } = relationPosition(row, maxRequests, maxCredits)
    const key = `${x}:${y}`
    const marker = markers.get(key)
    if (marker) marker.count++
    else markers.set(key, { row, x, y: y ?? 0, count: 1 })
  }
  const plotSummary = known.map(row => `${row.name}，${row.requests} 次请求，回传积分 ${valueText(row.credits, 4)}${row.missingCredits ? `，${row.missingCredits} 次未回传` : ""}`).join("；")
  const accessibleSummary = `请求与积分图表，${requestCount} 次请求，${rows.length} 个模型${plotSummary ? `；${plotSummary}` : ""}`
  const toggleStats = () => {
    const next = !showStats
    const update = () => { setShowStats(next) }
    try { void withAnimation(Animation.easeOut(0.25), update).catch(update) }
    catch { update() }
  }
  return <VStack alignment="leading" spacing={7} padding={{ horizontal: 10, vertical: 8 }}
    frame={{ maxWidth: "infinity", alignment: "leading" }} background={{ style: palette.blueWash, shape: { type: "rect", cornerRadius: layout.radius } }}>
    <HStack spacing={5}>
      <Image systemName="chart.xyaxis.line" font="caption2" foregroundStyle={palette.blue} accessibilityHidden />
      <Text font="caption2" fontWeight="semibold" foregroundStyle={palette.ink} accessibilityAddTraits="isHeader">请求与积分</Text>
    </HStack>
    <VStack alignment="leading" spacing={5} padding={{ horizontal: 7, vertical: 6 }}
      frame={{ maxWidth: "infinity", alignment: "leading" }}
      background={{ style: palette.band, shape: { type: "rect", cornerRadius: layout.smallRadius } }}>
      {rows.length > 0 && <Button buttonStyle="plain" accessibilityLabel={accessibleSummary} accessibilityValue={showStats ? "已显示具体统计" : "图表模式"}
        accessibilityHint="切换图表中的请求次数和模型数量" action={toggleStats}>
        <VStack alignment="leading" spacing={5} frame={{ maxWidth: "infinity", minHeight: layout.hitTarget, alignment: "leading" }} contentShape="rect">
          {known.length > 0 && <VStack alignment="leading" spacing={4}>
          <VStack frame={{ height: 65 }} accessibilityHidden>
            <GeometryReader>{({ size }) => {
              const left = 42, right = 12, top = 10, bottom = 50
              const width = Math.max(1, size.width - left - right)
              return <ZStack alignment="topLeading" frame={{ width: size.width, height: 65 }} accessibilityHidden>
                <Rectangle fill={palette.edge} frame={{ width, height: 0.7 }} position={{ x: left + width / 2, y: top }} />
                <Rectangle fill={palette.edgeStrong} frame={{ width, height: 0.7 }} position={{ x: left + width / 2, y: bottom }} />
                <Text font="caption2" monospacedDigit foregroundStyle={palette.muted} lineLimit={1} minScaleFactor={0.6}
                  frame={{ width: left - 6, alignment: "trailing" }} position={{ x: (left - 6) / 2, y: top }}>{maxCredits > 0 ? valueText(maxCredits, 4) : ""}</Text>
                <Text font="caption2" monospacedDigit foregroundStyle={palette.muted} frame={{ width: left - 6, alignment: "trailing" }}
                  position={{ x: (left - 6) / 2, y: bottom }}>0</Text>
                <Text font="caption2" monospacedDigit foregroundStyle={palette.muted} position={{ x: left, y: 61 }}>0</Text>
                <Text font="caption2" monospacedDigit foregroundStyle={palette.muted} position={{ x: left + width, y: 61 }}>{valueText(maxRequests, 0)}</Text>
                {[...markers].map(([key, { row, x, y, count }]) => <ZStack key={key} frame={{ width: 18, height: 18 }}
                  background={{ style: palette.surface, shape: { type: "rect", cornerRadius: 4 } }}
                  scaleEffect={0.65 + progress * 0.35}
                  position={{ x: left + x * width, y: bottom - y * (bottom - top) }}
                  animation={{ animation: Animation.spring({ duration: 0.55, bounce: 0.18 }), value: `${key}:${progress}` }}>
                  <BrandMark row={row} size={18} />
                   {count > 1 && <Text font={8} fontWeight="semibold" monospacedDigit lineLimit={1}
                    foregroundStyle={palette.ink} padding={{ horizontal: 3 }}
                     background={{ style: palette.surface, shape: { type: "rect", cornerRadius: 4 } }} offset={{ x: 7, y: -7 }}>{count}</Text>}
                </ZStack>)}
              </ZStack>
            }}</GeometryReader>
          </VStack>
          <HStack spacing={4}>
            <Text font="caption2" foregroundStyle={palette.muted} frame={{ maxWidth: "infinity", alignment: "leading" }}>回传积分 ↑</Text>
            <Text font="caption2" foregroundStyle={palette.muted}>请求次数 →</Text>
          </HStack>
          </VStack>}
          <RequestDistribution rows={rows} total={requestCount} progress={progress} showStats={showStats} />
        </VStack>
      </Button>}
      {markers.size < known.length && <Text font="caption2" foregroundStyle={palette.muted}>散点数字表示该位置的模型数</Text>}
      {!known.length && (empty ?? <Text font="caption2" foregroundStyle={palette.muted}>暂无积分数据</Text>)}
      {known.length > 0 && known.length < rows.length && <Text font="caption2" foregroundStyle={palette.muted}>{`${rows.length - known.length} 个模型缺少积分数据`}</Text>}
      {known.some(row => row.missingCredits) && <Text font="caption2" foregroundStyle={palette.muted}>部分请求未回传积分</Text>}
    </VStack>
  </VStack>
}

function DailyBars({ days, totals, progress }: { days: number[]; totals: number[]; progress: number }) {
  const max = Math.max(1, ...totals)
  return <VStack alignment="leading" spacing={4} padding={{ horizontal: 10, vertical: 8 }}
    frame={{ maxWidth: "infinity", alignment: "leading" }} background={{ style: palette.orangeWash, shape: { type: "rect", cornerRadius: layout.radius } }}>
    <Text font="caption2" fontWeight="semibold" foregroundStyle={palette.ink} accessibilityAddTraits="isHeader">每日请求柱状图</Text>
    <HStack spacing={3}>
      {days.map((day, index) => <VStack key={day} spacing={2} frame={{ maxWidth: "infinity" }} accessibilityElement="ignore"
        accessibilityLabel={`${chinaDate(day)}，${totals[index]} 次请求`}>
        <ZStack alignment="bottom" frame={{ maxWidth: "infinity", height: 34 }} accessibilityHidden>
          <RoundedRectangle cornerRadius={3} fill={palette.well} frame={{ width: 14, height: 34 }} />
          {totals[index] > 0 && <RoundedRectangle cornerRadius={3} fill={palette.chartBlue}
            frame={{ width: 14, height: Math.max(2, 34 * totals[index] / max) }}
            scaleEffect={{ x: 1, y: Math.max(0.03, progress), anchor: "bottom" }}
            animation={{ animation: Animation.easeOut(0.55), value: `${totals[index]}:${max}:${progress}` }} />}
        </ZStack>
        <DailyLabel day={day} count={totals[index]} compact={days.length > 4} />
      </VStack>)}
    </HStack>
  </VStack>
}
