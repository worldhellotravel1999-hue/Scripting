import {
  AbortController, Button, Canvas, Circle, GeometryReader, HStack, Image, Map, MapCircle, MapCompass, MapScaleView,
  Marker, Navigation, NavigationStack, ProgressView, Rectangle, ScrollView, Spacer, Text, TextField,
  VStack, ZStack, modifiers, useColorScheme, useEffect, useMemo, useObservable, useRef, useState,
} from "scripting"
import type { CanvasRenderingContext, Color } from "scripting"
import { fetchExitProbe, formatIPAddress, formatIPLocation, getPrivacyMode, setPrivacyMode } from "./utils/ip"
import { approximateRadiusMeters, hasCoordinates } from "./utils/map"
import { lookupAddress, validIPAddress } from "./utils/lookup"
import type { LookupResult } from "./utils/lookup"
import { accessTypeLabel, detectionTime, locationDetails, networkDetails, networkIdentity, overviewStatusLine } from "./utils/details"
import { activeRiskFlags, shouldShowRiskScale } from "./utils/flags"
import { buildWidgetSnapshot, saveWidgetSnapshot } from "./utils/widget_sync"
import { scheduleWidgetReload } from "./utils/widget_reload"
import { diagnoseNetwork } from "./utils/network"
import type { NetworkReport } from "./utils/network_model"
import { NetworkSection, ServiceSection } from "./network_section"
import { SortableModules } from "./sortable_modules"
import { scoreModules } from "./score_modules"
import { NetworkSettingsPanel } from "./network_settings"
import { fetchGeoReport, sameIP, withTimeout } from "./utils/geo"
import type { ExitObservation, GeoReport, GeoRow } from "./utils/geo"
import { fetchIPPure, prewarmIPPurePage } from "./utils/ippure"
import type { IPPureReport } from "./utils/ippure"
import { assessWebRTC, fetchWebRTC, normalizeRTCAddress } from "./utils/webrtc"
import type { WebRTCReport } from "./utils/webrtc"
import {
  ACCENT, Band, CODE, FlagRow, GradientTitle, IconButton, LABEL_WIDTH, LINE, Note, PAGE_BG,
  Reveal, RiskScale, Row, SURFACE, ScanLine, StatusDot, Tag, animate, animateIfCurrent, tinted, useEntrance,
} from "./theme"
import {
  PROBE_SKELETON, SEG_A, SEG_B, SEG_BACKSLASH, SEG_C, SEG_D, SEG_E, SEG_F, SEG_G, SEG_SLASH,
  clockLockFrame, clockProbeFrame, sevenSegmentKind, sevenSegmentMask, sevenSegmentWeight, wrapClockLines,
} from "./utils/seven_segment"

type PageState = {
  loading: boolean
  error: string | null
  ip: string
  source: string
  manual: boolean
  result: LookupResult | null
  lookupLoading: boolean
  geo: GeoReport | null
  pure: IPPureReport | null
  pureLoading: boolean
  rtc: WebRTCReport | null
  rtcLoading: boolean
  network: NetworkReport | null
  networkLoading: boolean
  updatedAt: string
  /** 本轮核心归属是否已完成；失败时为 false，顶部状态行不冒充完成时间。 */
  coreComplete: boolean
  /** 检测轮次号：每次发起查询（含相同 IP 的手动重查）递增，驱动电子钟重新跳字→锁定。 */
  round: number
}
const EMPTY: PageState = {
  loading: true, error: null, ip: "", source: "", manual: false,
  result: null, lookupLoading: true, geo: null, pure: null, pureLoading: true, rtc: null, rtcLoading: true,
  network: null, networkLoading: true, updatedAt: "", coreComplete: false, round: 0,
}
const GEO_SOURCES = ["Cloudflare", "IP2Location", "DB-IP", "MaxMind", "IPInfo.io", "Bilibili"]
const TITLE_COLORS: Color[] = [
  "#16B8A6", "#1FAEC0", "#279FC5", "#3F93D9", "#5A86E2",
  "#7278E8", "#8673E8", "#9A6DE0", "#C05FB5",
]
// “Report ip” 逐字拆分与配色按索引固定，拆一次即可；
// AnimatedTitle 每次重渲直接复用，不再重复 split / 取色。
const TITLE_LETTERS = "Report ip".split("").map((char, index) => ({
  char, index, color: TITLE_COLORS[index] as Color, delay: 0.11 + index * 0.08,
}))
function clean(...values: (string | null | undefined)[]) {
  return values.find(value => value && value !== "—") || "—"
}
// 地图外观固定，提到模块级避免每次渲染重建配置对象。
const MAP_STYLE = { style: "standard", elevation: "realistic", showsTraffic: false } as const

/** 顶部状态文案；把它抽成字符串，动画才能按文案变化触发而不是每次渲染都触发。 */
function statusLine(state: PageState): string {
  return overviewStatusLine({
    loading: state.loading,
    pureLoading: state.pureLoading,
    networkLoading: state.networkLoading,
    rtcLoading: state.rtcLoading,
    updatedAt: state.updatedAt,
    coreComplete: state.coreComplete,
  })
}

function CloseGlyph() {
  return <ZStack frame={{ width: 38, height: 38 }}
    overlay={<Circle stroke={{ shapeStyle: "rgba(118,139,168,0.28)", strokeStyle: { lineWidth: 1 } }} />}
    shadow={{ color: "rgba(22,36,56,0.16)", radius: 5, y: 1 }}>
    <Circle fill="rgba(39,159,197,0.52)" frame={{ width: 14, height: 14 }} offset={{ x: -7, y: -5 }} />
    <Circle fill="rgba(134,115,232,0.52)" frame={{ width: 14, height: 14 }} offset={{ x: 7, y: -5 }} />
    <Circle fill="rgba(240,101,145,0.52)" frame={{ width: 14, height: 14 }} offset={{ x: 0, y: 7 }} />
  </ZStack>
}

const LETTER_EASE = Animation.easeOut(0.5)

/** 单个字母的入场。整行共用一个可见性状态，逐字错峰只交给动画 delay。 */
function RevealLetter({ char, color, delay, visible }: {
  char: string; color: Color; delay: number; visible: boolean
}) {
  return <Text font={15} fontWeight="semibold" foregroundStyle={color}
    opacity={visible ? 1 : 0}
    blur={visible ? 0 : 3}
    offset={{ x: 0, y: visible ? 0 : 4 }}
    scaleEffect={visible ? 1 : 0.86}
    animation={{ animation: delay > 0 ? LETTER_EASE.delay(delay) : LETTER_EASE, value: visible }}>
    {char}
  </Text>
}

function AnimatedTitle() {
  const shown = useEntrance(6)
  return <HStack spacing={0.15} padding={{ horizontal: 15, vertical: 6 }}
    opacity={shown ? 1 : 0.3}
    scaleEffect={shown ? 1 : 0.95}
    animation={{ animation: Animation.easeOut(0.55), value: shown }}
    accessibilityLabel="Report ip">
    {TITLE_LETTERS.map(({ char, index, color, delay }) => char === " "
      ? <ZStack key={`space-${index}`} frame={{ width: 4.4, height: 18 }} />
      : <RevealLetter key={`${char}-${index}`} char={char} color={color}
        delay={delay} visible={shown} />)}
  </HStack>
}

function LocationMap({ info, privacy }: { info: NonNullable<LookupResult["info"]>; privacy: boolean }) {
  // 相机位置只在挂载时创建一次：以前每次父组件重渲染都会新建一个 observable，
  // 地图会跟着重新定位（检测期间反复提交状态时尤其明显）。
  const cameraRef = useRef<ReturnType<typeof MapCameraPosition.region> | null>(null)
  if (cameraRef.current == null) {
    cameraRef.current = MapCameraPosition.region({
      center: { latitude: info.lat, longitude: info.lon },
      span: { latitudeDelta: 0.08, longitudeDelta: 0.08 },
    })
  }
  const camera = useObservable(cameraRef.current)
  const [copied, setCopied] = useState(false)
  const [openingMap, setOpeningMap] = useState(false)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const openTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const coordinate = `${info.lat.toFixed(4)}, ${info.lon.toFixed(4)}`
  const title = [info.city, info.country].filter(Boolean).join(" · ") || formatIPAddress(info.query, privacy)
  const radius = approximateRadiusMeters(info)

  useEffect(() => () => {
    if (copyTimer.current !== null) clearTimeout(copyTimer.current)
    if (pressTimer.current !== null) clearTimeout(pressTimer.current)
    if (openTimer.current !== null) clearTimeout(openTimer.current)
  }, [])

  function copyCoordinates() {
    Pasteboard.setString(coordinate)
    animate(() => setCopied(true), Animation.bouncy({ duration: 0.3 }))
    if (copyTimer.current !== null) clearTimeout(copyTimer.current)
    copyTimer.current = setTimeout(() => {
      try { animate(() => setCopied(false)) }
      catch (error) { console.log("[IP检测] 坐标复制状态", String(error)) }
    }, 1500)
  }

  function openMapsWithFeedback() {
    if (openTimer.current !== null || pressTimer.current !== null) return
    animate(() => setOpeningMap(true), Animation.snappy({ duration: 0.14 }))
    pressTimer.current = setTimeout(() => {
      pressTimer.current = null
      try { animate(() => setOpeningMap(false), Animation.snappy({ duration: 0.18 })) }
      catch (error) { console.log("[IP检测] 地图按钮反馈", String(error)) }
    }, 230)
    openTimer.current = setTimeout(() => {
      openTimer.current = null
      void openInMaps()
    }, 380)
  }

  async function openInMaps() {
    const center = { latitude: info.lat, longitude: info.lon }
    try {
      const items = await MapSearch.locate({
        query: [info.city, info.regionName, info.country].filter(Boolean).join(" ") || info.query,
        region: { center, span: { latitudeDelta: 0.2, longitudeDelta: 0.2 } },
      })
      if (items.length > 0) {
        await items[0].openInMaps({ mapType: "standard" })
        return
      }
      const fallback = await MapSearch.locate({ query: `${info.lat},${info.lon}` })
      if (fallback.length > 0) await fallback[0].openInMaps()
    } catch (error) {
      console.log("[IP检测] 打开系统地图失败", error)
    }
  }

  return <VStack alignment="leading" spacing={10} frame={{ maxWidth: "infinity", alignment: "leading" }}>
    <HStack spacing={8} alignment="center" frame={{ maxWidth: "infinity" }}>
      <VStack alignment="leading" spacing={3} frame={{ maxWidth: "infinity", alignment: "leading" }}>
        <Text font={12} fontWeight="medium" lineLimit={2} fixedSize={{ horizontal: false, vertical: true }}>
          {formatIPLocation(info, title)}</Text>
        <Text font={11} fontDesign="monospaced" foregroundStyle={CODE.input}>{coordinate}</Text>
      </VStack>
      <IconButton icon={copied ? "checkmark" : "doc.on.doc"} label={copied ? "坐标已复制" : "复制坐标"}
        action={copyCoordinates} active={copied} />
      <IconButton icon="arrow.up.right" label="在系统地图中打开" action={openMapsWithFeedback}
        iconSize={18} pressed={openingMap} />
    </HStack>
    <Map
      cameraPosition={camera}
      mapStyle={MAP_STYLE}
      annotationTitles="visible"
      controls={<><MapCompass /><MapScaleView /></>}
      modifiers={modifiers()
        .frame({ height: 236 })
        .frame({ maxWidth: "infinity" })
        .clipShape({ type: "rect", cornerRadius: 14 })}
    >
      <MapCircle
        center={{ latitude: info.lat, longitude: info.lon }}
        radius={radius}
        fillColor="rgba(255, 59, 48, 0.16)"
        strokeColor="systemRed"
        strokeStyle={{ lineWidth: 1 }}
      />
      <Marker title={title} coordinate={{ latitude: info.lat, longitude: info.lon }}
        systemImage="network" tint="systemRed" />
    </Map>
    <Note text="IP 定位通常只到城市；红圈表示大致范围，并非精确街道位置。" />
  </VStack>
}

function LocationRow({ row, privacy }: { row: GeoRow; privacy: boolean }) {
  return <Row label={row.source}>
    <VStack alignment="leading" spacing={3} frame={{ maxWidth: "infinity", alignment: "leading" }}>
      <Text font={13} foregroundStyle={row.status === "ok" ? CODE.value : "secondaryLabel"}
        fixedSize={{ horizontal: false, vertical: true }} contentTransition="opacity">
        {row.status === "ok" ? row.location : row.note || "暂不可用"}
      </Text>
      {row.status === "ok" && row.note ? <Text font={10} foregroundStyle={ACCENT.orange}
        fixedSize={{ horizontal: false, vertical: true }}>
        {row.note + (row.ip ? ` · ${formatIPAddress(row.ip, privacy)}` : "")}
      </Text> : null}
    </VStack>
  </Row>
}

function LocationSection({ result, pure, rows, privacy, expanded, onToggle }: {
  result: LookupResult | null; pure: IPPureReport | null; rows: GeoRow[]
  privacy: boolean; expanded: boolean; onToggle: () => void
}) {
  const info = result?.info
  const available = hasCoordinates(info)
  const showingMap = expanded && available
  return <Band title={showingMap ? "地图" : "位置"} icon={showingMap ? "map.fill" : "mappin.and.ellipse"}
    iconEffect
    hint={showingMap ? "地图视图" : pure?.locations.length ? "IPPure · 多源对照" : "多源对照"}
    accessory={available ? <IconButton icon={showingMap ? "list.bullet" : "map.fill"}
      label={showingMap ? "返回位置列表" : "展开地图"} action={onToggle} active={showingMap} /> : null}
    shaded order={1}>
    {showingMap && info ? <VStack key="location-map" alignment="leading" spacing={0}
      frame={{ maxWidth: "infinity", alignment: "leading" }}
      transition={Transition.opacity().combined(Transition.scale(0.97)).combined(Transition.offset({ x: 0, y: 10 }))}>
      <LocationMap key={`${info.query}-${info.lat},${info.lon}`} info={info} privacy={privacy} />
    </VStack> : <VStack key="location-list" alignment="leading" spacing={0}
      frame={{ maxWidth: "infinity", alignment: "leading" }}
      transition={Transition.opacity().combined(Transition.offset({ x: 0, y: 8 }))}>
      {info && !available ? <Note text="归属数据未提供有效经纬度，暂时无法显示地图。" /> : null}
      {rows.map(row => <LocationRow key={row.source} row={row} privacy={privacy} />)}
      {info ? <Row label={result?.infoSource || "归属参考"} value={formatIPLocation(info)} /> : null}
      {result?.infoSource === "ip-api.com" ? <Note text="本次归属使用 HTTP 回退，传输未加密。" /> : null}
      {locationDetails(info).map(row => <Row key={row.label} label={row.label} value={row.value} />)}
      <Note text={pure?.locations.length
        ? `IPPure 补充：${pure.locations.map(row => row.source).join("、")}。各服务实际出口见下方。`
        : "位置来自 IP 数据库；不同出口已单独标注。"} />
    </VStack>}
  </Band>
}

function TrafficRatio({ value, loading }: { value: IPPureReport["traffic"]; loading: boolean }) {
  const [human, setHuman] = useState(0)
  useEffect(() => { animate(() => setHuman(value?.human || 0), Animation.smooth({ duration: 0.8 })) }, [value?.human])
  return <Row label="人机流量比">
    <VStack alignment="leading" spacing={5} frame={{ maxWidth: "infinity", alignment: "leading" }}>
      <HStack spacing={0} frame={{ maxWidth: "infinity", height: 5 }}>
        <GeometryReader>{({ size }) => <HStack spacing={0} frame={{ width: size.width, height: 5 }} clipShape="capsule">
          <Rectangle fill={value ? ACCENT.green : LINE}
            frame={{ width: value ? size.width * human / 100 : size.width, height: 5 }}
            animation={{ animation: Animation.smooth({ duration: 0.8 }), value: human }} />
          {value ? <Rectangle fill={ACCENT.pink} frame={{ width: size.width * (100 - human) / 100, height: 5 }}
            animation={{ animation: Animation.smooth({ duration: 0.8 }), value: human }} /> : null}
        </HStack>}</GeometryReader>
      </HStack>
      <HStack spacing={3}>
        <Text font={10} fontDesign="monospaced" foregroundStyle={ACCENT.green} contentTransition="numericText">
          {`human ${value ? value.human.toFixed(2) + "%" : "—"}`}</Text>
        <Spacer />
        <Text font={10} fontDesign="monospaced" foregroundStyle={ACCENT.pink} contentTransition="numericText">
          {`bot ${value ? value.bot.toFixed(2) + "%" : "—"}`}</Text>
      </HStack>
      <Text font={10} foregroundStyle="secondaryLabel" contentTransition="opacity"
        animation={{ animation: Animation.easeOut(0.3), value: value ? "ready" : loading ? "loading" : "none" }}>
        {value ? "ASN 流量统计 · IPPure" : loading ? "正在查询 IPPure…" : "本次未取得统计"}</Text>
    </VStack>
  </Row>
}

function ScorePending({ loading }: { loading: boolean }) {
  return <HStack spacing={8} padding={{ vertical: 10 }}>
    {loading ? <ProgressView controlSize="small" /> : null}
    <Text font={12} foregroundStyle="secondaryLabel">{loading ? "正在获取评分…" : "本次未取得同地址评分"}</Text>
  </HStack>
}

function ReputationFlags({ reputation, proxy }: {
  reputation: LookupResult["reputation"]; proxy?: boolean | null
}) {
  const flags = activeRiskFlags(reputation, proxy)
  return <>
    {flags.map((flag, index) => <FlagRow key={flag.id} label={flag.label} delay={index * 55} />)}
  </>
}

function ReputationDetails({ reputation }: { reputation: LookupResult["reputation"] }) {
  const devices = reputation?.devices
  const first = detectionTime(reputation?.firstSeen)
  const last = detectionTime(reputation?.lastSeen)
  return <>
    {reputation?.confidence != null ? <Row label="阳性置信度" value={`${reputation.confidence}%`} mono /> : null}
    {devices?.address != null || devices?.subnet != null ? <Row label="设备估算">
      <VStack alignment="leading" spacing={4} frame={{ maxWidth: "infinity", alignment: "leading" }}>
        {devices.address != null ? <Text font={13} fontDesign="monospaced" foregroundStyle={CODE.number} contentTransition="numericText">{`此 IP · ${devices.address.toLocaleString()} 台`}</Text> : null}
        {devices.subnet != null ? <Text font={11} fontDesign="monospaced" foregroundStyle={CODE.number} contentTransition="numericText">
          {`所在网段 · ${devices.subnet.toLocaleString()} 台`}</Text> : null}
      </VStack>
    </Row> : null}
    {first && first !== last ? <Row label="首次检出" value={first} mono /> : null}
    {last ? <Row label="最近检出" value={last} mono /> : null}
    {reputation ? <Note text="置信度表示对阳性检测的把握；设备数为数据库估算。记录时间为 UTC，不代表本机当前行为。" /> : null}
  </>
}

function WebRTCRows({ report, exits, loading, manual, privacy }: {
  report: WebRTCReport | null; exits: ExitObservation[]; loading: boolean; manual: boolean; privacy: boolean
}) {
  const result = useMemo(() => assessWebRTC(report, exits, loading, manual), [report, exits, loading, manual])
  const color = result.tone === "ok" ? ACCENT.green : result.tone === "warning" ? ACCENT.orange : ACCENT.violet
  // 只依赖候选列表身份；地址匹配与标签拼装按候选缓存，检测期间反复重渲不再重复算。
  const rows = useMemo(() => {
    const candidates = manual || loading ? [] : report?.candidates || []
    return {
      hasMdns: candidates.some(c => c.scope === "mdns"),
      items: candidates.filter(c => c.scope !== "mdns").map(candidate => {
        const matches = exits.filter(exit => sameIP(normalizeRTCAddress(exit.ip) || "", candidate.address))
        const label = candidate.type === "relay" ? "中继地址" : candidate.scope === "local" ? "本地地址"
          : candidate.type === "srflx" ? "STUN 公网" : "WebRTC 公网"
        return { key: `${candidate.type}-${candidate.address}-${candidate.protocol}`, label, candidate, matches }
      }),
    }
  }, [report, exits, loading, manual])
  return <>
    <Row label="WebRTC"><HStack spacing={7}>
      {loading && !manual ? <ProgressView controlSize="small" /> : null}
      <Tag text={result.label} color={color} />
    </HStack></Row>
    <Note text={result.note} />
    {rows.items.map(({ key, label, candidate, matches }) =>
      <Row key={key} label={label}>
        <VStack alignment="leading" spacing={3} frame={{ maxWidth: "infinity", alignment: "leading" }}>
          <Text font={13} fontDesign="monospaced" foregroundStyle={candidate.scope === "public" ? ACCENT.blue : "secondaryLabel"}
            fixedSize={{ horizontal: false, vertical: true }}>{formatIPAddress(candidate.address, privacy)}</Text>
          <Text font={10} foregroundStyle="secondaryLabel" fixedSize={{ horizontal: false, vertical: true }}>
            {`${candidate.type} · ${candidate.protocol.toUpperCase()}${matches.length ? " · 与 " + matches.map(exit => exit.source).join(" / ") + " 一致" : ""}`}</Text>
        </VStack>
      </Row>)}
    {rows.hasMdns ? <Row label="本地候选" value="mDNS 已隐藏地址" /> : null}
  </>
}

/**
 * 查询输入框自己持有输入状态：每敲一个字只重渲染这一格，
 * 不再把整棵分区树（十几个 Band、仪表、曲线）重建一遍。
 */
function SearchField({ onCommit, onDirty }: {
  onCommit: (value: string) => void
  onDirty: () => void
}) {
  const [value, setValue] = useState("")
  return <TextField title="IP 地址" prompt="输入 IPv4 / IPv6"
    value={value} onChanged={next => { setValue(next); onDirty() }}
    autofocus textFieldStyle="plain" font={17} fontDesign="monospaced"
    foregroundStyle={CODE.input}
    keyboardType="asciiCapable" textInputAutocapitalization="never" autocorrectionDisabled
    submitLabel="search" onSubmit={() => onCommit(value)}
    frame={{ maxWidth: "infinity", minHeight: 34, alignment: "leading" }}
    transition={Transition.opacity().combined(Transition.offset({ x: 0, y: 7 }))} />
}

// 电子钟点亮段沿用 CODE.input 的浅深双色（Canvas fillStyle 需要具体色值字符串）。
const CLOCK_LIT = { light: "#1F6796", dark: "#8DD5FF" } as const

/** 在 ctx 当前路径里追加一段两端斜切的六边形笔段（水平、垂直、斜向通用）。 */
function appendSegmentPath(ctx: CanvasRenderingContext, x0: number, y0: number, x1: number, y1: number, r: number) {
  const dx = x1 - x0, dy = y1 - y0
  const len = Math.hypot(dx, dy) || 1
  const ux = dx / len, uy = dy / len
  const nx = -uy, ny = ux
  const c = Math.min(len * 0.4, r * 0.85)
  ctx.moveTo(x0, y0)
  ctx.lineTo(x0 + ux * c + nx * r, y0 + uy * c + ny * r)
  ctx.lineTo(x1 - ux * c + nx * r, y1 - uy * c + ny * r)
  ctx.lineTo(x1, y1)
  ctx.lineTo(x1 - ux * c - nx * r, y1 - uy * c - ny * r)
  ctx.lineTo(x0 + ux * c - nx * r, y0 + uy * c - ny * r)
  ctx.closePath()
}

function appendDotPath(ctx: CanvasRenderingContext, x: number, y: number, radius: number) {
  ctx.moveTo(x + radius, y)
  ctx.arc(x, y, radius, 0, Math.PI * 2)
}

/** 单个数码管槽位的笔段 / 分隔点画进 ctx；lit 为 true 画亮段，false 画“8”底影。 */
function drawSegmentSlot(ctx: CanvasRenderingContext, ch: string, ox: number, oy: number,
  u: number, h: number, r: number, lit: boolean, separatorLit: boolean) {
  const kind = sevenSegmentKind(ch)
  if (kind === "dot" || kind === "colon") {
    // 分隔点没有底影；亮暗完全由 separatorLit 决定（跳字期闪烁，锁定后常亮）。
    if (!separatorLit) return
    const cx = ox + u * 0.5
    const dotR = Math.max(1.15, r * 1.08)
    if (kind === "dot") appendDotPath(ctx, cx, oy + h - r * 1.1, dotR)
    else {
      appendDotPath(ctx, cx, oy + h * 0.32, dotR)
      appendDotPath(ctx, cx, oy + h * 0.70, dotR)
    }
    return
  }
  if (kind === "space") return

  // 轻微斜体倾角（上端略向右），还原电子钟数码管的经典字形。
  const lean = u * 0.045
  const slant = (x: number, y: number): [number, number] => [ox + x + lean * (1 - y / h), oy + y]

  const bar = (x0: number, y0: number, x1: number, y1: number) => {
    const [ax, ay] = slant(x0, y0), [bx, by] = slant(x1, y1)
    appendSegmentPath(ctx, ax, ay, bx, by, r)
  }

  if (kind === "dash") {
    const mask = lit ? sevenSegmentMask(ch) : SEG_G
    if (mask & SEG_G) bar(r + u * 0.04, h * 0.5, u - r - u * 0.04, h * 0.5)
    return
  }

  // 数字位（含 x 与 /）底影统一画完整的“8”，点亮时画真实段形。
  const mask = lit ? sevenSegmentMask(ch) : (SEG_A | SEG_B | SEG_C | SEG_D | SEG_E | SEG_F | SEG_G)
  const xL = r + u * 0.06, xR = u - r - u * 0.06
  const yT = r, yM = h * 0.5, yB = h - r
  const gap = r * 1.5
  if (mask & SEG_A) bar(xL + gap, yT, xR - gap, yT)
  if (mask & SEG_G) bar(xL + gap * 0.85, yM, xR - gap * 0.85, yM)
  if (mask & SEG_D) bar(xL + gap, yB, xR - gap, yB)
  if (mask & SEG_F) bar(xL, yT + gap, xL, yM - gap)
  if (mask & SEG_B) bar(xR, yT + gap, xR, yM - gap)
  if (mask & SEG_E) bar(xL, yM + gap, xL, yB - gap)
  if (mask & SEG_C) bar(xR, yM + gap, xR, yB - gap)
  // 斜杠与隐私 x 的交叉斜段：x = 正斜 + 反斜两条对角笔段同时点亮。
  if (mask & SEG_SLASH) bar(xL - r * 0.2, yB - r * 0.2, xR + r * 0.2, yT + r * 0.2)
  if (mask & SEG_BACKSLASH) bar(xL - r * 0.2, yT + r * 0.2, xR + r * 0.2, yB - r * 0.2)
}

function lineWeight(text: string): number {
  let total = 0
  for (const ch of Array.from(text)) total += sevenSegmentWeight(ch)
  return Math.max(1, total)
}

/** 整条 IP 电子钟一次画完：长 IPv6 自动折行且各行共用同一笔段字号；先画“8”底影再画亮段。 */
function drawSevenSegmentClock(ctx: CanvasRenderingContext, size: { width: number; height: number },
  text: string, separatorLit: boolean, dark: boolean) {
  const width = Math.max(1, size.width), height = Math.max(1, size.height)
  ctx.clearRect(0, 0, width, height)
  if (!text) return
  const MAX_UNIT = 14.2
  const lines = wrapClockLines(text, 13.8)
  const rowH = height / lines.length
  let unit = MAX_UNIT
  for (const line of lines) {
    unit = Math.min(unit, (width - 1) / lineWeight(line), (rowH - 1.5) / 1.86)
  }
  unit = Math.max(2.2, unit)
  const h = unit * 1.86
  const r = Math.max(0.8, unit * 0.082)
  const litColor = dark ? CLOCK_LIT.dark : CLOCK_LIT.light

  // 1) 未点亮“8”字底影：整行所有“8”合并成一条 path 一次 fill。
  ctx.fillStyle = tinted(litColor, dark ? 0.095 : 0.08)
  ctx.beginPath()
  for (let row = 0; row < lines.length; row++) {
    const chars = Array.from(lines[row])
    const originY = rowH * row + (rowH - h) * 0.5
    let x = 0.5
    for (let i = 0; i < chars.length; i++) {
      const advance = unit * sevenSegmentWeight(chars[i])
      if (sevenSegmentKind(chars[i]) !== "dot" && sevenSegmentKind(chars[i]) !== "colon") {
        drawSegmentSlot(ctx, chars[i], x, originY, unit, h, r, false, false)
      }
      x += advance
    }
  }
  ctx.fill()

  // 2) 点亮段 + 分隔点（separatorLit=false 时分隔点不画，形成闪烁）：同样合并成一条 path。
  //    段形直接瞬时切换，不做透明度/位置过渡。
  ctx.fillStyle = litColor
  ctx.beginPath()
  for (let row = 0; row < lines.length; row++) {
    const chars = Array.from(lines[row])
    const originY = rowH * row + (rowH - h) * 0.5
    let x = 0.5
    for (let i = 0; i < chars.length; i++) {
      drawSegmentSlot(ctx, chars[i], x, originY, unit, h, r, true, separatorLit)
      x += unit * sevenSegmentWeight(chars[i])
    }
  }
  ctx.fill()
}

const CLOCK_TICK_MS = 40

/**
 * 电子闹钟式 IP 显示：七段数码管 + 浅淡“8”字底影，只用段形瞬时跳变。
 * - 出口探测中：骨架各位独立跳字、分隔点闪烁（直到拿到出口 IP 才转锁定）；
 * - IP 到达 / 手动查询（含重复查同一 IP）：跳字后从左到右依次锁定常亮，完成后彻底停止定时器；
 * - 隐私开关切换：直接按当前 step 用新 target 重算，锁定位段形立即换、不重播动画；
 * - 全程无 numericText 滚轮、无位置漂移、无模糊。
 */
function IPScanValue({ ip, scanning, privacy, manual, round }: {
  ip: string; scanning: boolean; privacy: boolean; manual: boolean; round: number
}) {
  const dark = useColorScheme() === "dark"
  const target = ip ? formatIPAddress(ip, privacy) : ""
  const probing = !ip && scanning

  const [probeTick, setProbeTick] = useState(0)
  const [lockStep, setLockStep] = useState(0)
  const [lockSpec, setLockSpec] = useState({ leadSteps: 3, lockSteps: 11 })
  // 记录上一轮是否处于探测态，用来区分“探测后首次拿到 IP”与“手动查询直接给目标”。
  const wasProbingRef = useRef(!ip && scanning)

  // 探测阶段跳字定时器：仅在 !ip && scanning 时运行。
  useEffect(() => {
    if (!probing) return
    let tick = 0
    setProbeTick(0)
    const timer = setInterval(() => {
      try {
        tick += 1
        setProbeTick(tick)
      } catch (error) {
        console.log("[IP检测] 电子钟探测跳字", String(error))
        clearInterval(timer)
      }
    }, CLOCK_TICK_MS + 12)
    return () => clearInterval(timer)
  }, [probing, round])

  // 目标锁定定时器：依赖不含 scanning 原值，所以出口先到、归属收尾把 scanning 变 false 时不会重播。
  // privacy 也故意不进依赖：隐私开关只改变传给 clockLockFrame 的 target，锁定位直接换段形。
  useEffect(() => {
    if (!ip) {
      wasProbingRef.current = probing
      return
    }
    const cameFromProbe = wasProbingRef.current
    wasProbingRef.current = false
    // 步长 40ms：探测后 1 步前奏 + 10 步扫锁（0.44s）；手动查询 4 步全位跳字 + 13 步扫锁（0.68s）。
    const spec = cameFromProbe
      ? { leadSteps: 1, lockSteps: 10 }
      : manual
        ? { leadSteps: 4, lockSteps: 13 }
        : { leadSteps: 3, lockSteps: 11 }
    const stopAt = spec.leadSteps + spec.lockSteps
    let step = 0
    setLockSpec(spec)
    setLockStep(0)
    const timer = setInterval(() => {
      try {
        step += 1
        setLockStep(step)
        if (step >= stopAt) clearInterval(timer)
      } catch (error) {
        console.log("[IP检测] 电子钟锁定跳字", String(error))
        clearInterval(timer)
      }
    }, CLOCK_TICK_MS)
    return () => clearInterval(timer)
  }, [ip, round, probing, manual])

  const slots = !ip
    ? probing
      ? clockProbeFrame(probeTick)
      : { text: "—", separatorLit: true, settled: true, lockedCount: 1 }
    : clockLockFrame(target, lockStep, lockSpec.leadSteps, lockSpec.lockSteps)

  const displayText = slots.text || PROBE_SKELETON
  const lineCount = Math.min(3, wrapClockLines(displayText, 13.8).length)
  const height = lineCount === 1 ? 34 : lineCount === 2 ? 52 : 72

  return <HStack frame={{ maxWidth: "infinity", minHeight: height, alignment: "leading" }}
    animation={{ animation: Animation.easeOut(0.22), value: height }}>
    <Canvas opaque={false}
      modifiers={modifiers().frame({ maxWidth: "infinity", height })}
      draw={(ctx, size) => drawSevenSegmentClock(ctx, size, displayText, slots.separatorLit, dark)} />
  </HStack>
}

function ExitRows({ state, privacy }: { state: PageState; privacy: boolean }) {
  // 出口对照行按状态派生数据缓存；网络诊断落地时会重渲十几次，
  // 拼接与 sameIP 比对不必每次都做一遍。
  const { exits, differs, hasLocation } = useMemo(() => {
    const exits: ExitObservation[] = state.manual ? [] : [
      ...(state.ip ? [{ source: state.source || "当前出口", ip: state.ip, location: "" }] : []),
      ...(state.geo?.exits || []),
      ...(state.pure?.exit ? [state.pure.exit] : []),
      ...(state.network?.domesticExit ? [{ source: "IPIP.net", ip: state.network.domesticExit.ip,
        location: [state.network.domesticExit.location, state.network.domesticExit.isp].filter(Boolean).join(" · ") }] : []),
    ]
    return { exits, differs: exits.some(exit => state.ip && !sameIP(exit.ip, state.ip)),
      hasLocation: exits.some(exit => !!exit.location) }
  }, [state.manual, state.ip, state.source, state.geo, state.pure, state.network])
  return <>
    <WebRTCRows report={state.rtc} exits={exits} loading={state.rtcLoading} manual={state.manual} privacy={privacy} />
    {!state.manual ? <Note text="HTTP 出口对照 · 国内探针同样遵循当前分流规则" /> : null}
    {state.manual ? <Row label="出口对照" value="手动查询不检测设备出口" /> : <>
      {exits.map(exit => <Row key={exit.source} label={exit.source}>
        <VStack alignment="leading" spacing={3} frame={{ maxWidth: "infinity", alignment: "leading" }}>
          <Text font={13} fontDesign="monospaced"
            foregroundStyle={sameIP(exit.ip, state.ip) ? CODE.input : ACCENT.orange}
            fixedSize={{ horizontal: false, vertical: true }}>{formatIPAddress(exit.ip, privacy)}</Text>
          {exit.location ? <Text font={11} foregroundStyle="secondaryLabel"
            fixedSize={{ horizontal: false, vertical: true }}>{exit.location}</Text> : null}
        </VStack>
      </Row>)}
      <Row label="对照结果">
        <Tag text={state.loading ? "检测中" : exits.length < 2 ? "数据不足" : differs ? "存在出口差异" : "出口一致"}
          color={state.loading || exits.length < 2 ? ACCENT.violet : differs ? ACCENT.orange : ACCENT.green} />
      </Row>
      <Note text={differs
        ? "分流或 IPv4 / IPv6 路径可能造成出口差异，不能据此判定 WebRTC 泄露。"
        : "出口对照仅反映本次请求路径。"} />
    </>}
  </>
}

export default function IPPage({ initialAddress }: { initialAddress?: string }) {
  const dismiss = Navigation.useDismiss()
  const [privacy, setPrivacy] = useState(getPrivacyMode())
  const privacyCurrent = useRef(privacy)
  const [state, setState] = useState<PageState>(EMPTY)
  const [searchOpen, setSearchOpen] = useState(false)
  const [mapExpanded, setMapExpanded] = useState(false)
  const [queryError, setQueryError] = useState("")
  const [copied, setCopied] = useState(false)
  const request = useRef(0)
  const networkController = useRef<AbortController | null>(null)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  async function detect(address?: string) {
    const run = ++request.current
    networkController.current?.abort()
    const controller = new AbortController()
    networkController.current = controller
    const manual = !!address
    // 页面加载与出口探测互不依赖，提前并行；手动查询没有这段空档，预热无益反而多留一个隐藏页。
    if (!manual) prewarmIPPurePage()
    animateIfCurrent(() => run === request.current, () => {
      setCopied(false)
      setMapExpanded(false)
      setState(previous => run === request.current
        ? { ...EMPTY, ip: address || "", manual, rtcLoading: !manual, networkLoading: !manual, round: run } : previous)
      setQueryError("")
      setSearchOpen(false)
    }, Animation.easeOut(0.28))
    let ip = address || ""
    let source = manual ? "手动查询" : ""
    // 合并同一时间窗内的状态补丁：网络诊断会并发落地十几项服务，
    // 若每项各提交一次，整棵分区树会被反复重建（滚动就会卡）。
    // 这里按 ~48 ms 节流，多条补丁合成一次 setState，数据一条不丢。
    type Patch = Partial<PageState> | ((previous: PageState) => Partial<PageState>)
    let pending: Patch[] = []
    let flushTimer: ReturnType<typeof setTimeout> | null = null
    let lastFlush = 0
    const flush = () => {
      flushTimer = null
      if (!pending.length) return
      const patches = pending
      pending = []
      lastFlush = Date.now()
      animateIfCurrent(() => run === request.current, () => {
        setState(previous => {
          if (run !== request.current) return previous
          // 按提交顺序逐条叠加，函数式补丁仍能看到前一条的结果。
          let next = previous
          for (const patch of patches) {
            next = { ...next, ...(typeof patch === "function" ? patch(next) : patch) }
          }
          return next
        })
      })
    }
    const flushNow = () => {
      if (flushTimer !== null) { clearTimeout(flushTimer); flushTimer = null }
      flush()
    }
    const DELAY = 48
    // 支持函数式补丁：错误文案需要按“更重要”的信息决定是否覆盖。
    const update = (patch: Patch) => {
      if (run !== request.current) return
      pending.push(patch)
      if (flushTimer !== null) return
      const wait = Math.max(0, DELAY - (Date.now() - lastFlush))
      flushTimer = wait === 0 ? setTimeout(flush, 0) : setTimeout(flush, wait)
    }
    // 次要错误（位置源、快照写入）不得抹掉更重要的查询错误。
    const updateError = (message: string) => update(previous => previous.error ? {} : { error: message })
    let coreResultReady = false
    let latestResult: LookupResult | null = null
    let latestPure: IPPureReport | null = null
    let latestNetwork: NetworkReport | null = null
    const saveSnapshot = () => {
      if (run !== request.current || !coreResultReady || !ip) return
      let saved = false
      try {
        saved = saveWidgetSnapshot(buildWidgetSnapshot({
          ip, info: latestResult?.info ?? null, connection: latestResult?.connection ?? null,
          reputation: latestResult?.reputation ?? null, pure: latestPure, manual, network: latestNetwork,
        }))
      } catch (error) { console.log("[IP检测] 小组件快照保存失败", String(error)) }
      if (saved) scheduleWidgetReload()
      else updateError("本次检测完成，但小组件快照未能保存，请重试。")
    }
    let networkTask: Promise<NetworkReport | null> | null = null
    const startNetwork = (contextIP: string | null) => {
      networkTask = diagnoseNetwork(contextIP, controller.signal, network => update({ network }))
        .then(network => {
          latestNetwork = network
          update({ network, networkLoading: false })
          saveSnapshot()
          return network
        })
        .catch(() => {
          latestNetwork = null
          update({ networkLoading: false })
          saveSnapshot()
          return null
        })
      return networkTask
    }
    // WebRTC 独立于 HTTP 出口探测；两者并行，HTTP 失败也能显示实际候选。
    const rtcTask = manual ? Promise.resolve() : fetchWebRTC(() => run === request.current)
      .then(rtc => update({ rtc, rtcLoading: false }))
      .catch(() => update({ rtc: { status: "error", candidates: [], errors: [], note: "WebRTC 检测失败，请重试。" }, rtcLoading: false }))
    try {
      if (!manual) {
        const probe = await withTimeout(fetchExitProbe(controller.signal), 7000)
        if (run !== request.current) return
        if (!probe) throw new Error("未能获取出口 IP，请检查网络后重新检测")
        ip = probe.address
        source = probe.source
      }
      update({ ip, source })
      if (!manual) startNetwork(ip)
      let lookupCoreComplete = false
      const lookupTask = lookupAddress(ip, true, controller.signal)
        .then(result => {
          latestResult = result
          lookupCoreComplete = !!result.info
          coreResultReady = true
          update({ result, lookupLoading: false, error: result.info ? null : "归属查询暂不可用，已保留同地址风险数据" })
          saveSnapshot()
          return result
        })
        .catch(error => {
          lookupCoreComplete = false
          update({ lookupLoading: false, error: String(error).replace(/^Error: /, "") })
          return null
        })
      const geoTask = fetchGeoReport(ip, !manual, controller.signal)
        .then(geo => { update({ geo }); return geo })
        .catch(() => { updateError("部分位置来源暂时不可用"); return null })
      const pureTask = fetchIPPure(ip, () => run === request.current, controller.signal)
        .then(pure => {
          latestPure = pure
          update({ pure, pureLoading: false })
          saveSnapshot()
          return pure
        })
        .catch(() => {
          latestPure = null
          update({ pureLoading: false })
          saveSnapshot()
          return null
        })

      await Promise.all([lookupTask, geoTask])
      if (run !== request.current) return
      // 只有核心归属成功才记录本轮完成时间；失败保持 updatedAt 为空并在右上角提示未完成。
      update(lookupCoreComplete
        ? { loading: false, coreComplete: true, updatedAt: new Date().toLocaleTimeString("zh-CN", { hour12: false }) }
        : { loading: false, coreComplete: false, updatedAt: "" })
      flushNow()
      await Promise.all([rtcTask, pureTask, networkTask])
      if (run !== request.current) return
      saveSnapshot()
    } catch (error) {
      if (run !== request.current) return
      if (!manual && !networkTask) startNetwork(null)
      update({ loading: false, lookupLoading: false, pureLoading: false, coreComplete: false, updatedAt: "",
        error: String(error).replace(/^Error: /, "") })
    }
    // 收尾提交不等待节流窗口，避免最后一条结果多停留一帧。
    flushNow()
  }

  function search(value: string) {
    const ip = value.trim()
    if (!validIPAddress(ip)) {
      animate(() => setQueryError("请输入有效的 IPv4 或 IPv6 地址"), Animation.snappy({ duration: 0.24 }))
      return
    }
    void detect(ip)
  }

  function toggleSearch() {
    // 用函数式更新，避免连点两下时闭包里的旧值把面板重新打开。
    animate(() => {
      setQueryError("")
      setSearchOpen(open => !open)
    }, Animation.easeOut(0.28))
  }

  function togglePrivacy() {
    const next = !privacyCurrent.current
    let saved = false
    try { saved = setPrivacyMode(next) }
    catch (error) { console.log("[IP检测] 隐私设置保存失败", String(error)) }
    if (!saved) {
      setState(previous => ({ ...previous, error: "隐私设置未能保存，请重试。" }))
      return
    }
    privacyCurrent.current = next
    animate(() => setPrivacy(privacyCurrent.current))
    scheduleWidgetReload()
  }

  function copyIP() {
    if (!state.ip) return
    Pasteboard.setString(state.ip)
    animate(() => setCopied(true), Animation.bouncy({ duration: 0.3 }))
    if (copyTimer.current !== null) clearTimeout(copyTimer.current)
    copyTimer.current = setTimeout(() => {
      try { animate(() => setCopied(false)) }
      catch (error) { console.log("[IP检测] 复制状态复位", String(error)) }
    }, 1600)
  }

  useEffect(() => {
    void detect(initialAddress && validIPAddress(initialAddress) ? initialAddress : undefined)
    return () => {
      request.current++
      networkController.current?.abort()
      if (copyTimer.current !== null) clearTimeout(copyTimer.current)
    }
  }, [])

  const info = state.result?.info
  const flags = state.result?.reputation
  const pure = state.pure
  // 派生数据只依赖查询结果与 pure；检测期间页面会被反复重渲，
  // 不缓存的话每帧几百次 find / 字段拼装。
  const identity = useMemo(
    () => networkIdentity(info, pure, state.result?.connection),
    [info, pure, state.result?.connection],
  )
  const asn = identity.asn || "—"
  const network = identity.organization || "—"
  const hosting = pure?.networkType === "hosting" ? true : flags?.hosting ?? info?.hosting
  const proxy = flags?.proxy ?? info?.proxy
  const attribute = useMemo(() => accessTypeLabel(info, flags, pure), [info, flags, pure])
  const geoRows = useMemo(() => GEO_SOURCES.map(source => pure?.locations.find(row => row.source === source)
    || state.geo?.rows.find(row => row.source === source)
    || { source, ip: null, location: "", status: "unavailable" as const,
      note: state.loading ? "查询中…" : "暂不可用" }),
  [pure, state.geo, state.loading])
  const risk = flags?.risk ?? null
  const detecting = state.loading || state.pureLoading || state.networkLoading || state.rtcLoading
  const refresh = () => detect(state.manual ? state.ip : undefined)
  const toggleMap = () => animate(() => setMapExpanded(value => !value), Animation.spring({ duration: 0.38, bounce: 0.12 }))

  return <NavigationStack>
    <ScrollView navigationTitle="Report ip" navigationBarTitleDisplayMode="inline"
      toolbarBackground={{ style: SURFACE, bars: ["navigationBar"] }}
      toolbarBackgroundVisibility={{ visibility: "visible", bars: ["navigationBar"] }}
      background={PAGE_BG} scrollIndicator="hidden" scrollDismissesKeyboard="interactively"
      refreshable={refresh}
      toolbar={{
        cancellationAction:
          <Button action={dismiss} role="close" buttonStyle="plain" accessibilityLabel="关闭">
            <CloseGlyph />
          </Button>,
        principal:
           <AnimatedTitle />,
      }}>
      <VStack spacing={0} padding={{ horizontal: 12, top: 10, bottom: 28 }}
        frame={{ maxWidth: 760, alignment: "center" }}>
        <VStack spacing={0} frame={{ maxWidth: "infinity", alignment: "leading" }}
          background={SURFACE} clipShape={{ type: "rect", cornerRadius: 18 }}>
          <ScanLine active={detecting} />
          <SortableModules manual={state.manual} modules={{
          overview: <Band order={0}>
            <HStack spacing={5} padding={{ bottom: 12 }}>
              <StatusDot active={detecting} color={state.error ? ACCENT.orange : ACCENT.teal} />
              <Text font={11} fontWeight="medium" foregroundStyle="secondaryLabel">
                {state.manual ? "手动查询" : "当前出口"}</Text>
              <Spacer />
              <Text font={10} foregroundStyle="secondaryLabel" contentTransition="opacity"
                animation={{ animation: Animation.easeOut(0.3), value: statusLine(state) }}>
                {statusLine(state)}</Text>
              <IconButton icon={searchOpen ? "xmark" : "magnifyingglass"} label={searchOpen ? "关闭 IP 查询" : "查询 IP"}
                action={toggleSearch} active={searchOpen} />
              <IconButton icon="arrow.clockwise" label="重新检测" action={refresh} disabled={state.loading} />
            </HStack>
            <HStack spacing={10} alignment="center" padding={{ bottom: 9 }}>
              <HStack frame={{ width: LABEL_WIDTH, alignment: "leading" }}><GradientTitle title="IP" /></HStack>
              <ZStack alignment="leading" frame={{ maxWidth: "infinity", minHeight: 34 }}>
                {searchOpen ? <SearchField key="ip-query"
                  onCommit={(value: string) => search(value)}
                  onDirty={() => { if (queryError) setQueryError("") }} />
                  : <HStack key="ip-display" spacing={3}
                    frame={{ maxWidth: "infinity", alignment: "leading" }}
                    transition={Transition.opacity().combined(Transition.offset({ x: 0, y: -7 }))}>
                    <IPScanValue ip={state.ip} scanning={state.loading} privacy={privacy} manual={state.manual} round={state.round} />
                    <IconButton icon={privacy ? "eye.slash" : "eye"} label={privacy ? "显示完整 IP" : "隐藏 IP"}
                      action={togglePrivacy} active={!privacy} />
                    <IconButton icon={copied ? "checkmark" : "doc.on.doc"} label={copied ? "已复制" : "复制完整 IP"}
                      action={copyIP} active={copied} disabled={!state.ip} />
                  </HStack>}
              </ZStack>
            </HStack>
            {searchOpen && queryError ? <Text font={11} foregroundStyle={ACCENT.red}
              padding={{ leading: LABEL_WIDTH + 10, bottom: 9 }}
              transition={Transition.opacity()}>{queryError}</Text> : null}
            {state.manual ? <Button action={() => { void detect() }} buttonStyle="plain">
              <HStack spacing={5} padding={{ bottom: 8 }}
                transition={Transition.opacity().combined(Transition.offset({ x: 0, y: -4 }))}>
                <Image systemName="arrow.uturn.backward" font={10} />
                <Text font={11}>返回当前出口</Text>
              </HStack>
            </Button> : null}
            {state.error ? <HStack alignment="top" spacing={6} padding={{ vertical: 8 }}
              transition={Transition.opacity().combined(Transition.offset({ x: 0, y: -5 }))}>
              <Image systemName="exclamationmark.circle" font={12} foregroundStyle={ACCENT.orange} />
              <Text font={11} foregroundStyle={ACCENT.orange}
                contentTransition="opacity"
                animation={{ animation: Animation.easeOut(0.32), value: state.error }}
                fixedSize={{ horizontal: false, vertical: true }}>{state.error}</Text>
            </HStack> : null}
            <Row label="ASN">
              <VStack alignment="leading" spacing={4} frame={{ maxWidth: "infinity", alignment: "leading" }}>
                <Text font={14} fontDesign="monospaced" foregroundStyle={CODE.input}>{asn}</Text>
                <Text font={12} foregroundStyle={CODE.value} fixedSize={{ horizontal: false, vertical: true }}>{network}</Text>
              </VStack>
            </Row>
            {networkDetails(info, network).map(row => <Row key={row.label} label={row.label} value={row.value} />)}
            <Row label="AS 域名" value={clean(pure?.domain, state.result?.connection?.domain)} mono />
            {flags?.hostname ? <Row label="IP 主机名" value={privacy ? "已隐藏 · 顶部眼睛可显示" : flags.hostname} mono={!privacy} /> : null}
            <Row label="IP 范围" value={privacy && clean(pure?.range, flags?.range) !== "—"
              ? "已隐藏 · 顶部眼睛可显示" : clean(pure?.range, flags?.range)} mono={!privacy} />
            <TrafficRatio value={pure?.traffic || null} loading={state.pureLoading} />
          </Band>,

          location: <LocationSection result={state.result} pure={pure} rows={geoRows} privacy={privacy}
            expanded={mapExpanded} onToggle={toggleMap} />,

          attributes: <Band order={2}>
            <Row label="IP 来源">
              <Tag text={pure?.isBroadcast == null ? state.pureLoading ? "查询中" : "暂无判定" : pure.isBroadcast ? "广播 IP" : "原生 IP"}
                color={pure?.isBroadcast == null ? ACCENT.violet : pure.isBroadcast ? ACCENT.pink : ACCENT.teal} />
            </Row>
            <Row label="IP 属性"><Tag text={attribute} color={hosting ? ACCENT.pink : ACCENT.blue} /></Row>
            <ReputationFlags reputation={flags || null} proxy={proxy} />
            <Note text="IP 来源与住宅分类由 IPPure 补充；代理与风险标记来自 ip-api / proxycheck，仅列出已命中项，未列出可能是未命中或暂无数据。" />
          </Band>,

          ...scoreModules(pure, state.ip),
          proxycheck: <Band title="proxycheck 风险" hint="proxycheck.io" shaded order={5}>
            {risk == null ? <ScorePending loading={state.lookupLoading} />
              : shouldShowRiskScale(risk) ? <Reveal key={`pc-${state.ip}`}>
                <RiskScale value={risk} />
              </Reveal> : null}
            <ReputationDetails reputation={flags || null} />
          </Band>,

          leak: <Band title="泄露检测" icon="network" hint="WebRTC · 出口对照" order={6}>
            <ExitRows state={state} privacy={privacy} />
          </Band>,
          network: <NetworkSection report={state.network} loading={state.networkLoading} manual={state.manual} privacy={privacy} />,
          media: <ServiceSection report={state.network} group="media" loading={state.networkLoading} />,
          ai: <ServiceSection report={state.network} group="ai" loading={state.networkLoading} />,
          settings: <NetworkSettingsPanel onSaved={() => { scheduleWidgetReload(); void refresh() }} />,
          }} />
        </VStack>
        <HStack spacing={5} padding={{ top: 13 }} foregroundStyle="secondaryLabel">
          <Image systemName="arrow.down" font={9} />
          <Text font={10}>下拉刷新 · 点击眼睛切换隐私显示</Text>
        </HStack>
      </VStack>
    </ScrollView>
  </NavigationStack>
}
