/* Hallmark · shape: app screen · theme: Report ip (by request) · modes: light+dark · v2.0.0
 * One continuous native report; the ranked models and their measured usage lead. */
import { HStack, Image, Rectangle, RoundedRectangle, Text, VStack,
  type DynamicShapeStyle, type ShapeStyle, type VStackProps, type VirtualNode,
} from "scripting"

export const palette = {
  page: { light: "#EDF1F6", dark: "#090E16" },
  surface: { light: "#FFFFFF", dark: "#111823" },
  band: { light: "#F6F8FB", dark: "#171F2C" },
  well: { light: "#EBEFF2", dark: "#26313D" },
  edge: { light: "#DDE4E7", dark: "#3A464C" },
  edgeStrong: { light: "#B8C4C9", dark: "#64737A" },
  ink: { light: "#20282D", dark: "#F1F5F5" },
  muted: { light: "#56646B", dark: "#C0CBCE" },
  faint: { light: "#69777D", dark: "#A4B0B3" },
  chartBlue: { light: "#28789A", dark: "#82C5E1" },
  blue: { light: "#245D78", dark: "#B8D7E3" },
  blueWash: { light: "#E4F0F4", dark: "#293A41" },
  green: { light: "#28643D", dark: "#B3DCB9" },
  greenBright: { light: "#4D8C60", dark: "#91C99B" },
  greenWash: { light: "#E6F1E8", dark: "#293B30" },
  orange: { light: "#805524", dark: "#EBC491" },
  orangeWash: { light: "#F8EEDD", dark: "#3B3022" },
  red: { light: "#A43C46", dark: "#F8A7AD" },
  redWash: { light: "#F8E6E8", dark: "#3E292F" },
  pinkWash: { light: "#F4F1F3", dark: "#1C1D25" },
  logoPaper: { light: "#FFFFFF", dark: "#F1F5F5" },
  rankGold: { light: "#EBD59D", dark: "#D7BE81" },
  rankSilver: { light: "#DCE1E2", dark: "#C2CACD" },
  rankBronze: { light: "#DEB99E", dark: "#CEA78B" },
  medalInk: { light: "#342F24", dark: "#302A20" },
  rankBar: { light: "#748A82", dark: "#839E96" },
  heat1: { light: "#DFEDE4", dark: "#253E35" },
  heat2: { light: "#BBD9C5", dark: "#335646" },
  heat3: { light: "#8CBC9D", dark: "#406B54" },
  heat4: { light: "#387452", dark: "#80B694" },
  heat5: { light: "#225C3E", dark: "#A4D7B5" },
  heatOnStrong: { light: "#FFFFFF", dark: "#11261B" },
} satisfies Record<string, DynamicShapeStyle>

export const layout = {
  gutter: 16, radius: 8, smallRadius: 5, maxWidth: 680,
  pageInset: 12, reportRadius: 18, sectionIcon: 26, controlFace: 34, hitTarget: 44,
}

// A label only: the owning Menu, NavigationLink or Button supplies the native interaction.
export function ActionLabel({ title, icon, glyph, menu = false, ink = palette.ink, fill = palette.band, emphasized = false, compact = false }: {
  title?: string; icon: string; glyph?: VirtualNode; menu?: boolean
  ink?: DynamicShapeStyle; fill?: DynamicShapeStyle; emphasized?: boolean; compact?: boolean
}) {
  return <VStack spacing={0} frame={{ minWidth: layout.hitTarget, minHeight: layout.hitTarget }} contentShape="rect">
    <HStack spacing={compact ? 4 : 6} padding={{ horizontal: title ? (compact ? 6 : 10) : 0 }}
      frame={{ minWidth: layout.controlFace, minHeight: layout.controlFace }}
      foregroundStyle={ink} background={{ style: fill, shape: { type: "rect", cornerRadius: layout.radius } }} overlay={<Outline />}>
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
  return <Rectangle fill={palette.edge} frame={{ height: 0.7 }} accessibilityHidden />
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
    background={palette.surface} clipShape={{ type: "rect", cornerRadius: radius }} overlay={<Outline radius={radius} />}>
    {Array.isArray(children) ? children.flat(2) : children}
  </VStack>
}
