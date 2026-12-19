/* WorkFree · warm paper / charcoal · restrained native glass controls.
 * Plain readable panels, quiet rims, and shared high-contrast semantic inks. */
import { HStack, Image, Rectangle, RoundedRectangle, Text, VStack,
  type Color, type DynamicShapeStyle, type Shape, type ShapeStyle, type VStackProps, type VirtualNode,
} from "scripting"

export const palette = {
  page: { light: "#F6F4F0", dark: "#111514" },
  surface: { light: "rgba(255,254,251,0.92)", dark: "rgba(29,34,32,0.94)" },
  band: { light: "rgba(243,241,235,0.76)", dark: "rgba(40,47,43,0.80)" },
  well: { light: "rgba(228,233,227,0.72)", dark: "rgba(49,60,53,0.76)" },
  edge: { light: "rgba(55,61,53,0.14)", dark: "rgba(226,235,223,0.15)" },
  edgeStrong: { light: "rgba(55,61,53,0.34)", dark: "rgba(226,235,223,0.36)" },
  ink: { light: "#343830", dark: "#F3F3EC" },
  muted: { light: "#565E54", dark: "#C2CBC0" },
  faint: { light: "#626B5F", dark: "#AEBBAA" },
  chartBlue: { light: "#466D76", dark: "#A2CCD0" },
  blue: { light: "#355F68", dark: "#B4D2D4" },
  blueWash: { light: "rgba(222,235,235,0.74)", dark: "rgba(41,61,61,0.76)" },
  blueWashStrong: { light: "rgba(203,224,230,0.88)", dark: "rgba(45,69,76,0.88)" },
  green: { light: "#365F45", dark: "#B4D5BC" },
  greenBright: { light: "#607F67", dark: "#98BDA2" },
  greenWash: { light: "rgba(226,236,223,0.74)", dark: "rgba(43,61,46,0.76)" },
  orange: { light: "#79572B", dark: "#DEC49C" },
  orangeBright: { light: "#B4763B", dark: "#D9AC74" },
  orangeWash: { light: "rgba(245,235,216,0.78)", dark: "rgba(63,52,36,0.78)" },
  red: { light: "#993F45", dark: "#F0B1B5" },
  redWash: { light: "rgba(246,228,226,0.78)", dark: "rgba(63,42,44,0.78)" },
  pinkWash: { light: "rgba(242,237,233,0.70)", dark: "rgba(41,39,40,0.72)" },
  logoPaper: { light: "#FFFEFB", dark: "#F3F3EC" },
  rankGold: { light: "#E4D3AA", dark: "#D7BE81" },
  rankSilver: { light: "#DCDFD8", dark: "#C2CAC3" },
  rankBronze: { light: "#DDBFA7", dark: "#CEA78B" },
  medalInk: { light: "#342F24", dark: "#302A20" },
  rankBar: { light: "#748A7C", dark: "#8AA695" },
  heat1: { light: "#DFEDE4", dark: "#253E35" },
  heat2: { light: "#BBD9C5", dark: "#335646" },
  heat3: { light: "#8CBC9D", dark: "#406B54" },
  heat4: { light: "#387452", dark: "#80B694" },
  heat5: { light: "#225C3E", dark: "#A4D7B5" },
  heatOnStrong: { light: "#FFFFFF", dark: "#11261B" },
  rim: {
    light: { gradient: [{ color: "rgba(255,255,255,0.94)", location: 0 }, { color: "rgba(55,61,53,0.16)", location: 1 }],
      startPoint: { x: 0, y: 0 }, endPoint: { x: 1, y: 1 } },
    dark: { gradient: [{ color: "rgba(235,243,230,0.24)", location: 0 }, { color: "rgba(235,243,230,0.06)", location: 1 }],
      startPoint: { x: 0, y: 0 }, endPoint: { x: 1, y: 1 } },
  },
  glassFill: {
    light: { gradient: [{ color: "rgba(255,255,255,0.78)", location: 0 }, { color: "rgba(246,244,239,0.56)", location: 1 }],
      startPoint: { x: 0, y: 0 }, endPoint: { x: 0, y: 1 } },
    dark: { gradient: [{ color: "rgba(255,255,255,0.10)", location: 0 }, { color: "rgba(255,255,255,0.04)", location: 1 }],
      startPoint: { x: 0, y: 0 }, endPoint: { x: 0, y: 1 } },
  },
  glassElevated: {
    light: { gradient: [{ color: "rgba(255,255,255,0.92)", location: 0 }, { color: "rgba(248,247,243,0.74)", location: 1 }],
      startPoint: { x: 0, y: 0 }, endPoint: { x: 0, y: 1 } },
    dark: { gradient: [{ color: "rgba(255,255,255,0.15)", location: 0 }, { color: "rgba(255,255,255,0.06)", location: 1 }],
      startPoint: { x: 0, y: 0 }, endPoint: { x: 0, y: 1 } },
  },
  glassRim: {
    light: { gradient: [{ color: "rgba(255,255,255,0.96)", location: 0 }, { color: "rgba(55,61,53,0.10)", location: 0.55 }, { color: "rgba(255,255,255,0.65)", location: 1 }],
      startPoint: { x: 0, y: 0 }, endPoint: { x: 1, y: 1 } },
    dark: { gradient: [{ color: "rgba(255,255,255,0.28)", location: 0 }, { color: "rgba(255,255,255,0.06)", location: 0.55 }, { color: "rgba(255,255,255,0.16)", location: 1 }],
      startPoint: { x: 0, y: 0 }, endPoint: { x: 1, y: 1 } },
  },
  glassDangerFill: {
    light: { gradient: [{ color: "rgba(250,235,233,0.86)", location: 0 }, { color: "rgba(244,222,220,0.64)", location: 1 }],
      startPoint: { x: 0, y: 0 }, endPoint: { x: 0, y: 1 } },
    dark: { gradient: [{ color: "rgba(240,120,126,0.18)", location: 0 }, { color: "rgba(180,68,74,0.10)", location: 1 }],
      startPoint: { x: 0, y: 0 }, endPoint: { x: 0, y: 1 } },
  },
  glassDangerRim: {
    light: { gradient: [{ color: "rgba(255,255,255,0.9)", location: 0 }, { color: "rgba(153,63,69,0.28)", location: 1 }],
      startPoint: { x: 0, y: 0 }, endPoint: { x: 1, y: 1 } },
    dark: { gradient: [{ color: "rgba(240,177,181,0.34)", location: 0 }, { color: "rgba(240,177,181,0.10)", location: 1 }],
      startPoint: { x: 0, y: 0 }, endPoint: { x: 1, y: 1 } },
  },
} satisfies Record<string, DynamicShapeStyle>

const metricTone = (light: Color, dark: Color, lightInk: Color, darkInk: Color) => ({
  color: { light, dark }, ink: { light: lightInk, dark: darkInk },
  wash: { light: { color: light, opacity: 0.09 }, dark: { color: dark, opacity: 0.12 } },
  band: { light: { color: light, opacity: 0.16 }, dark: { color: dark, opacity: 0.22 } },
} satisfies Record<string, DynamicShapeStyle>)
export type MetricTone = ReturnType<typeof metricTone>
// Small round metric icons shared by the usage matrix and the account chart headers.
export const matrixTones = {
  mint: metricTone("#009A72", "#49D9AB", "#007456", "#7DECC7"),
  blue: metricTone("#2276EB", "#65ABFF", "#195BB6", "#9AC8FF"),
  teal: metricTone("#009CAD", "#48D6DD", "#00707C", "#7AE9EF"),
  pink: metricTone("#EE427D", "#FF79A7", "#B62256", "#FF9EBE"),
  violet: metricTone("#7554E6", "#AC97FF", "#5939B7", "#C7B6FF"),
  orange: metricTone("#E77B21", "#FFAF61", "#AB4D08", "#FFC58D"),
}

// Model charts share the restrained home palette; the model panel uses the blue wash.
export const modelPalette = {
  paper: palette.surface,
  edge: palette.edge,
  ink: palette.ink,
  muted: palette.muted,
  blue: palette.blueWash,
  mint: palette.greenWash,
  apricot: palette.orangeWash,
  pink: palette.pinkWash,
  account: palette.surface,
  selected: palette.blueWashStrong,
  accent: palette.chartBlue,
  selectedInk: palette.blue,
} satisfies Record<string, DynamicShapeStyle>

export const layout = {
  gutter: 16, radius: 8, smallRadius: 5, maxWidth: 680,
  serviceBandInset: 10, serviceRowInset: 7,
  pageInset: 12, reportRadius: 18, reportGap: 10, sectionIcon: 26, controlFace: 34, hitTarget: 44,
  accountCardInset: 14, accountControlWidth: 44, accountControlPadding: 2, accountControlDivider: 0.75,
}

// iOS 26+ and a present native factory are both required. Unknown/older hosts get
// no glass prop at all; the RGBA fill and quiet rim remain the readable fallback.
// Only the calendar backdrop and compact controls need glass. Keep data cells flat.
type GlassFactory = { regular?: () => { interactive?: (value: boolean) => unknown } }
let glassSupport: { version: string; factory: GlassFactory; supported: boolean } | undefined
export function nativeGlass(shape: Shape) {
  try {
    const version = typeof Device === "undefined" ? "" : Device.systemVersion
    if (!/^\d+(?:\.\d+)*$/.test(version) || Number(version.split(".")[0]) < 26) return {}
    // The official example uses an injected UIGlass, not a module export.
    const factory = (globalThis as typeof globalThis & { UIGlass?: GlassFactory }).UIGlass
    if (!factory || typeof factory.regular !== "function") return {}
    if (!glassSupport || glassSupport.version !== version || glassSupport.factory !== factory) {
      let supported = false
      try {
        const glass = factory.regular()
        supported = !!glass && typeof glass.interactive === "function" && !!glass.interactive(false)
      } catch { /* Cache a failed bridge probe too; keep the readable fallback. */ }
      glassSupport = { version, factory, supported }
    }
    // The configured object above only probes support. Shape shorthand uses the
    // native default material; no unpublished class type or repeated allocation.
    return glassSupport.supported ? { glassEffect: shape } : {}
  } catch { return {} }
}

// A label only: the owning Menu, NavigationLink or Button supplies the native interaction.
export function ActionLabel({ title, icon, glyph, menu = false, ink = palette.ink, fill = palette.band, emphasized = false, compact = false }: {
  title?: string; icon: string; glyph?: VirtualNode; menu?: boolean
  ink?: DynamicShapeStyle; fill?: DynamicShapeStyle; emphasized?: boolean; compact?: boolean
}) {
  return <VStack spacing={0} frame={{ minWidth: layout.hitTarget, minHeight: layout.hitTarget }} contentShape="rect">
    <HStack spacing={compact ? 4 : 6} padding={{ horizontal: title ? (compact ? 6 : 10) : 0 }}
      frame={{ minWidth: layout.controlFace, minHeight: layout.controlFace }}
      foregroundStyle={ink} background={{ style: fill, shape: { type: "rect", cornerRadius: layout.radius } }}
      {...nativeGlass({ type: "rect", cornerRadius: layout.radius })} overlay={<Outline style={palette.rim} />}>
      {glyph ?? <Image systemName={icon} font="footnote" fontWeight="medium" accessibilityHidden />}
      {title ? <Text font="footnote" fontWeight={emphasized ? "semibold" : "medium"} lineLimit={1}
        minScaleFactor={compact ? 0.8 : undefined}>{title}</Text> : null}
      {menu ? <Image systemName="chevron.down" font="caption2" fontWeight="semibold" foregroundStyle={palette.muted} accessibilityHidden /> : null}
    </HStack>
  </VStack>
}
export const number = (value: number) => value.toLocaleString("zh-CN")

export const accents = {
  blue: { ink: palette.blue, wash: palette.well },
  green: { ink: palette.green, wash: palette.greenWash },
}
export type Accent = keyof typeof accents

export function Outline({ radius = layout.radius, style = palette.edge }: { radius?: number; style?: ShapeStyle | DynamicShapeStyle } = {}) {
  return <RoundedRectangle cornerRadius={radius} stroke={{ shapeStyle: style, strokeStyle: { lineWidth: 0.75 } }}
    allowsHitTesting={false} accessibilityHidden />
}

export function AccentGlyph({ icon, accent, size = 20 }: { icon: string; accent: Accent; size?: number }) {
  return <Image systemName={icon} font="subheadline" fontWeight="regular" foregroundStyle={accent === "green" ? palette.green : palette.muted}
    frame={{ width: size, height: size }} accessibilityHidden />
}

export function ReportHeader({ title, icon, trailing }: { title: string; icon: string; trailing?: VirtualNode }) {
  return <HStack spacing={8} frame={{ maxWidth: "infinity", alignment: "leading" }}>
    <HStack spacing={5} frame={{ maxWidth: "infinity", minHeight: layout.hitTarget, alignment: "leading" }}>
      <Image systemName={icon} font="caption2" foregroundStyle={palette.green} accessibilityHidden />
      <Text font="caption2" fontWeight="semibold" foregroundStyle={palette.ink} accessibilityAddTraits="isHeader">{title}</Text>
    </HStack>
    {trailing}
  </HStack>
}

export function Hairline() {
  return <Rectangle fill={palette.edge} frame={{ height: 0.7 }} allowsHitTesting={false} accessibilityHidden />
}

export function Band({ title, icon, detail, trailing, children, accent = "blue" }: {
  title?: string; icon?: string; detail?: string; trailing?: VirtualNode; children: VStackProps["children"]; accent?: Accent
}) {
  return <VStack alignment="leading" spacing={10} padding={{ horizontal: layout.gutter, vertical: 12 }} frame={{ maxWidth: "infinity", alignment: "leading" }}>
    {title ? <VStack alignment="leading" spacing={6}>
      <HStack spacing={8} frame={{ minHeight: 32 }}>
        <VStack alignment="leading" spacing={4} frame={{ maxWidth: "infinity", alignment: "leading" }}>
          <HStack spacing={6}>
            {icon ? <AccentGlyph icon={icon} accent={accent} /> : null}
            <Text font="headline" fontWeight="semibold" foregroundStyle={palette.ink} accessibilityAddTraits="isHeader">{title}</Text>
          </HStack>
          {detail ? <Text font="caption" foregroundStyle={palette.muted} fixedSize={{ horizontal: false, vertical: true }}>{detail}</Text> : null}
        </VStack>
        {trailing ? <VStack spacing={0} fixedSize={{ horizontal: true, vertical: false }}>{trailing}</VStack> : null}
      </HStack>
      <Hairline />
    </VStack> : null}
    {Array.isArray(children) ? children.flat(2) : children}
  </VStack>
}

export function Surface({ children, radius = layout.radius }: { children: VStackProps["children"]; radius?: number }) {
  return <VStack alignment="leading" spacing={0} frame={{ maxWidth: "infinity", alignment: "leading" }}
    background={{ style: palette.surface, shape: { type: "rect", cornerRadius: radius } }} overlay={<Outline radius={radius} />}>
    {Array.isArray(children) ? children.flat(2) : children}
  </VStack>
}
