import { Path2D, PathShape, type DynamicShapeStyle } from "scripting"
import { palette } from "./DashboardTheme"

// Transparent line marks for the login/account flow, drawn on the same 26 pt grid
// as the WorkBuddy / CodeBuddy platform marks. No tiles, no gradients, no fills.
export type LineAccountIcon =
  | "safari" | "key" | "cn" | "intl" | "legacy"
  | "account" | "credits" | "quota" | "renew" | "remove" | "replace"
  | "back" | "cancel" | "confirm" | "waiting" | "error" | "updated"
  | "uid" | "email" | "usage"

const lineIconInk: Record<LineAccountIcon, DynamicShapeStyle> = {
  safari: palette.blue, key: palette.orange, cn: palette.green, intl: palette.blue, legacy: palette.orange,
  account: palette.chartBlue, credits: palette.orange, quota: palette.blue, renew: palette.blue,
  remove: palette.red, replace: palette.orange, back: palette.muted, cancel: palette.muted,
  confirm: palette.green, waiting: palette.orange, error: palette.red, updated: palette.muted,
  uid: palette.blue, email: palette.green, usage: palette.blue,
}

type Draw = (path: Path2D, scale: number) => void
const pt = (x: number, y: number, scale: number) => ({ x: x * scale, y: y * scale })

const globe: Draw = (path, scale) => {
  const p = (x: number, y: number) => pt(x, y, scale)
  path.addEllipse({ x: 4.2 * scale, y: 4.2 * scale, width: 17.6 * scale, height: 17.6 * scale })
  path.addEllipse({ x: 9.2 * scale, y: 4.2 * scale, width: 7.6 * scale, height: 17.6 * scale })
  path.move(p(4.2, 13)).addLine(p(21.8, 13))
  path.move(p(5.4, 8.4)).addQuadCurve(p(20.6, 8.4), p(13, 6.2))
  path.move(p(5.4, 17.6)).addQuadCurve(p(20.6, 17.6), p(13, 19.8))
}

const drawings: Record<LineAccountIcon, Draw> = {
  safari: (path, scale) => {
    const p = (x: number, y: number) => pt(x, y, scale)
    path.addEllipse({ x: 4.2 * scale, y: 4.2 * scale, width: 17.6 * scale, height: 17.6 * scale })
    path.move(p(17.8, 8.2)).addLine(p(14.6, 14.6)).addLine(p(8.2, 17.8)).addLine(p(11.4, 11.4)).closeSubpath()
    path.addEllipse({ x: 12.1 * scale, y: 12.1 * scale, width: 1.8 * scale, height: 1.8 * scale })
  },
  key: (path, scale) => {
    const p = (x: number, y: number) => pt(x, y, scale)
    path.addEllipse({ x: 4.4 * scale, y: 4.8 * scale, width: 7.6 * scale, height: 7.6 * scale })
    path.move(p(10.4, 10.8)).addLine(p(19.8, 20.2))
    path.move(p(15.4, 15.8)).addLine(p(13.6, 17.6))
    path.move(p(18, 18.4)).addLine(p(16.2, 20.2))
  },
  cn: globe,
  intl: globe,
  legacy: globe,
  account: (path, scale) => {
    const p = (x: number, y: number) => pt(x, y, scale)
    path.addEllipse({ x: 8.4 * scale, y: 4.4 * scale, width: 9.2 * scale, height: 9.2 * scale })
    path.move(p(4.4, 21.4)).addCurve(p(21.6, 21.4), p(4.6, 14.4), p(21.4, 14.4))
  },
  credits: (path, scale) => {
    const p = (x: number, y: number) => pt(x, y, scale)
    path.addRoundedRect({ rect: { x: 3.6 * scale, y: 6.2 * scale, width: 18.8 * scale, height: 13.6 * scale }, cornerRadius: 2.6 * scale })
    path.move(p(4.4, 10.2)).addLine(p(21.6, 10.2))
    path.addEllipse({ x: 15.4 * scale, y: 11.8 * scale, width: 4 * scale, height: 4 * scale })
  },
  quota: (path, scale) => {
    const p = (x: number, y: number) => pt(x, y, scale)
    path.addRoundedRect({ rect: { x: 3.6 * scale, y: 6.4 * scale, width: 18.8 * scale, height: 13.2 * scale }, cornerRadius: 2.4 * scale })
    path.move(p(4.2, 10.4)).addLine(p(21.8, 10.4))
    path.move(p(6.8, 16.2)).addLine(p(11.6, 16.2))
  },
  renew: (path, scale) => {
    const p = (x: number, y: number) => pt(x, y, scale)
    path.move(p(18.2, 6.8))
    path.addCurve(p(20.4, 12.2), p(20.2, 8), p(20.8, 10))
    path.addCurve(p(13.2, 20.2), p(18.8, 17.2), p(16.6, 20.2))
    path.addCurve(p(5.8, 13), p(9.8, 20.2), p(5.8, 17))
    path.addCurve(p(13.6, 5.8), p(5.8, 8.8), p(8.8, 5.8))
    path.move(p(10, 2.8)).addLine(p(13.8, 5.8)).addLine(p(10, 8.8))
  },
  remove: (path, scale) => {
    const p = (x: number, y: number) => pt(x, y, scale)
    path.move(p(5, 7.8)).addLine(p(21, 7.8))
    path.move(p(9.8, 7.8)).addLine(p(9.8, 5.8)).addQuadCurve(p(11.4, 4.6), p(9.8, 4.8))
      .addLine(p(14.6, 4.6)).addQuadCurve(p(16.2, 5.8), p(16.2, 4.8)).addLine(p(16.2, 7.8))
    path.move(p(6.8, 7.8)).addLine(p(7.7, 20.4)).addQuadCurve(p(9.2, 21.4), p(7.9, 21.4))
      .addLine(p(16.8, 21.4)).addQuadCurve(p(18.3, 20.4), p(18.1, 21.4)).addLine(p(19.2, 7.8))
    path.move(p(10.8, 11.4)).addLine(p(11.1, 18.2))
    path.move(p(15.2, 11.4)).addLine(p(14.9, 18.2))
  },
  replace: (path, scale) => {
    const p = (x: number, y: number) => pt(x, y, scale)
    path.move(p(5.2, 9.2)).addLine(p(18.6, 9.2))
    path.move(p(15.4, 6.2)).addLine(p(18.6, 9.2)).addLine(p(15.4, 12.2))
    path.move(p(20.8, 16.8)).addLine(p(7.4, 16.8))
    path.move(p(10.6, 13.8)).addLine(p(7.4, 16.8)).addLine(p(10.6, 19.8))
  },
  back: (path, scale) => {
    const p = (x: number, y: number) => pt(x, y, scale)
    path.move(p(15.8, 5.4)).addLine(p(8.2, 13)).addLine(p(15.8, 20.6))
  },
  cancel: (path, scale) => {
    const p = (x: number, y: number) => pt(x, y, scale)
    path.move(p(7.2, 7.2)).addLine(p(18.8, 18.8))
    path.move(p(18.8, 7.2)).addLine(p(7.2, 18.8))
  },
  confirm: (path, scale) => {
    const p = (x: number, y: number) => pt(x, y, scale)
    path.move(p(5.4, 13.4)).addLine(p(10.4, 18.2)).addLine(p(20.6, 7.4))
  },
  waiting: (path, scale) => {
    const p = (x: number, y: number) => pt(x, y, scale)
    path.addEllipse({ x: 4.4 * scale, y: 4.4 * scale, width: 17.2 * scale, height: 17.2 * scale })
    path.move(p(13, 8)).addLine(p(13, 13)).addLine(p(16.6, 15.2))
  },
  error: (path, scale) => {
    const p = (x: number, y: number) => pt(x, y, scale)
    path.move(p(13, 4.2)).addLine(p(21.8, 19.6)).addQuadCurve(p(20.6, 21.2), p(22.4, 21.2))
      .addLine(p(5.4, 21.2)).addQuadCurve(p(4.2, 19.6), p(3.6, 21.2)).closeSubpath()
    path.move(p(13, 9.6)).addLine(p(13, 15.2))
    path.addEllipse({ x: 12.2 * scale, y: 17.2 * scale, width: 1.6 * scale, height: 1.6 * scale })
  },
  updated: (path, scale) => {
    const p = (x: number, y: number) => pt(x, y, scale)
    path.addEllipse({ x: 4.8 * scale, y: 5.2 * scale, width: 16.4 * scale, height: 16.4 * scale })
    path.move(p(13, 8.8)).addLine(p(13, 13.4)).addLine(p(16.2, 15.4))
    path.move(p(10, 3.6)).addLine(p(13, 3.6))
    path.move(p(13, 3.6)).addLine(p(13, 6.4))
  },
  uid: (path, scale) => {
    const p = (x: number, y: number) => pt(x, y, scale)
    path.move(p(9.8, 5.4)).addLine(p(8.4, 20.6))
    path.move(p(17, 5.4)).addLine(p(15.6, 20.6))
    path.move(p(5.2, 10)).addLine(p(20.8, 10))
    path.move(p(4.8, 16)).addLine(p(20.4, 16))
  },
  email: (path, scale) => {
    const p = (x: number, y: number) => pt(x, y, scale)
    path.addRoundedRect({ rect: { x: 3.6 * scale, y: 6.4 * scale, width: 18.8 * scale, height: 13.2 * scale }, cornerRadius: 2.4 * scale })
    path.move(p(4.6, 7.2)).addLine(p(13, 13.8)).addLine(p(21.4, 7.2))
  },
  usage: (path, scale) => {
    const p = (x: number, y: number) => pt(x, y, scale)
    path.move(p(5.4, 21.2)).addLine(p(20.6, 21.2))
    path.move(p(8.2, 21.2)).addLine(p(8.2, 14.6))
    path.move(p(13, 21.2)).addLine(p(13, 9.2))
    path.move(p(17.8, 21.2)).addLine(p(17.8, 5.4))
  },
}

export function AccountLineIcon({ name, size = 26 }: { name: LineAccountIcon; size?: number }) {
  const frame = { width: size, height: size }
  const stroke = {
    shapeStyle: lineIconInk[name],
    strokeStyle: { lineWidth: Math.max(1.35, size * 0.064), lineCap: "round" as const, lineJoin: "round" as const },
  }
  return <PathShape frame={frame} stroke={stroke} allowsHitTesting={false} accessibilityHidden
    draw={(path, drawn) => drawings[name](path, Math.min(drawn.width, drawn.height) / 26)} />
}
