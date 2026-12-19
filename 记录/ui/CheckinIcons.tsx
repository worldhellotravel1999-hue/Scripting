import { Path2D, PathShape, RoundedRectangle, ZStack, type Color, type DynamicShapeStyle, type ShapeStyle } from "scripting"
import { palette } from "./DashboardTheme"

export type CheckinSource = "work" | "code"

const markGrid = { width: 26, height: 26 }
const colors = {
  work: { top: "#7FA3C7", bottom: "#5F7FA6", detail: "#455F7D" },
  code: { top: "#78B8A8", bottom: "#4E8D84", detail: "#3A6C66" },
} as const

function WorkBuddyFace({ ink }: { ink: Color }) {
  return <ZStack frame={markGrid}>
    <PathShape fill="#FFFFFF" draw={p => {
      p.move({ x: 5.8, y: 13.6 })
      p.addLine({ x: 6.6, y: 9.6 }).addQuadCurve({ x: 7.9, y: 9.25 }, { x: 6.9, y: 8.8 })
      p.addLine({ x: 10.1, y: 11.4 }).addQuadCurve({ x: 15.9, y: 11.4 }, { x: 13, y: 10.45 })
      p.addLine({ x: 18.1, y: 9.25 }).addQuadCurve({ x: 19.4, y: 9.6 }, { x: 19.1, y: 8.8 })
      p.addLine({ x: 20.2, y: 13.6 }).addQuadCurve({ x: 21, y: 16.2 }, { x: 21, y: 14.7 })
      p.addQuadCurve({ x: 17.1, y: 20.4 }, { x: 21, y: 19.9 })
      p.addQuadCurve({ x: 8.9, y: 20.4 }, { x: 13, y: 21 })
      p.addQuadCurve({ x: 5, y: 16.2 }, { x: 5, y: 19.9 })
      p.addQuadCurve({ x: 5.8, y: 13.6 }, { x: 5, y: 14.7 }).closeSubpath()
    }} />
    <PathShape fill={ink} draw={p => {
      p.addRoundedRect({ rect: { x: 9.55, y: 14.1, width: 1.7, height: 3.3 }, cornerRadius: 0.85 })
      p.addRoundedRect({ rect: { x: 14.75, y: 14.1, width: 1.7, height: 3.3 }, cornerRadius: 0.85 })
    }} />
  </ZStack>
}

function CodeBuddyFace({ ink }: { ink: Color }) {
  return <ZStack frame={markGrid}>
    <PathShape fill="#FFFFFF" draw={p => {
      p.move({ x: 5.8, y: 13.6 })
      p.addQuadCurve({ x: 8.9, y: 9.35 }, { x: 4.5, y: 8.2 })
      p.addQuadCurve({ x: 10.35, y: 10.8 }, { x: 9.7, y: 9.9 })
      p.addQuadCurve({ x: 15.65, y: 10.8 }, { x: 13, y: 9.75 })
      p.addQuadCurve({ x: 17.1, y: 9.35 }, { x: 16.3, y: 9.9 })
      p.addQuadCurve({ x: 20.2, y: 13.6 }, { x: 21.5, y: 8.2 })
      p.addQuadCurve({ x: 21, y: 16.2 }, { x: 21, y: 14.7 })
      p.addQuadCurve({ x: 16.1, y: 20.05 }, { x: 21, y: 19.75 })
      p.addQuadCurve({ x: 9.9, y: 20.05 }, { x: 13, y: 21.7 })
      p.addQuadCurve({ x: 5, y: 16.2 }, { x: 5, y: 19.75 })
      p.addQuadCurve({ x: 5.8, y: 13.6 }, { x: 5, y: 14.7 }).closeSubpath()
    }} />
    <PathShape fill={ink} draw={p => {
      p.move({ x: 6.65, y: 15.6 })
      p.addQuadCurve({ x: 12.15, y: 14.3 }, { x: 9.2, y: 12.15 })
      p.addQuadCurve({ x: 13.85, y: 14.3 }, { x: 13, y: 15.25 })
      p.addQuadCurve({ x: 19.35, y: 15.6 }, { x: 16.8, y: 12.15 })
      p.addQuadCurve({ x: 16.15, y: 18.25 }, { x: 19.6, y: 18.4 })
      p.addQuadCurve({ x: 13, y: 16.5 }, { x: 14.3, y: 18.2 })
      p.addQuadCurve({ x: 9.85, y: 18.25 }, { x: 11.7, y: 18.2 })
      p.addQuadCurve({ x: 6.65, y: 15.6 }, { x: 6.4, y: 18.4 }).closeSubpath()
      p.addEllipse({ x: 12.05, y: 18.55, width: 1.9, height: 1.15 })
    }} />
    <PathShape fill="#FFFFFF" draw={p => {
      p.addEllipse({ x: 9.6, y: 14.95, width: 1.6, height: 1.6 })
      p.addEllipse({ x: 14.8, y: 14.95, width: 1.6, height: 1.6 })
    }} />
  </ZStack>
}

export function CheckinMark({ source, opacity, size = 20 }: { source: CheckinSource; opacity: number; size?: number }) {
  const { top, bottom, detail } = colors[source]
  const page: ShapeStyle = {
    gradient: [{ color: top, location: 0 }, { color: bottom, location: 1 }],
    startPoint: { x: 0.2, y: 0 }, endPoint: { x: 0.8, y: 1 },
  }
  return <ZStack frame={{ width: size, height: size }} opacity={opacity} accessibilityHidden>
    <ZStack frame={markGrid} scaleEffect={size / 26}>
      <RoundedRectangle cornerRadius={5.5} fill={page} frame={{ width: 22, height: 20 }} offset={{ x: 0, y: 1.2 }} />
      <PathShape fill={detail} draw={p => {
        p.addRoundedRect({ rect: { x: 7.3, y: 1.6, width: 2.4, height: 5.2 }, cornerRadius: 1.2 })
        p.addRoundedRect({ rect: { x: 16.3, y: 1.6, width: 2.4, height: 5.2 }, cornerRadius: 1.2 })
      }} />
      {source === "work" ? <WorkBuddyFace ink={detail} /> : <CodeBuddyFace ink={detail} />}
    </ZStack>
  </ZStack>
}

export const calendarMarkHeight = 8
const calendarMarkGrid = { width: 11, height: 9 }
const calendarMarkFrame = { width: 10, height: calendarMarkHeight }
const calendarInk = {
  work: palette.blue,
  code: palette.green,
  activity: palette.muted,
} satisfies Record<string, DynamicShapeStyle>

const workOutline = new Path2D(p => {
  p.move({ x: 1.2, y: 4 }).addLine({ x: 1.8, y: 1.4 })
  p.addQuadCurve({ x: 2.7, y: 1.15 }, { x: 2, y: 0.85 }).addLine({ x: 4, y: 2.65 })
  p.addQuadCurve({ x: 7, y: 2.65 }, { x: 5.5, y: 2.2 }).addLine({ x: 8.3, y: 1.15 })
  p.addQuadCurve({ x: 9.2, y: 1.4 }, { x: 9, y: 0.85 }).addLine({ x: 9.8, y: 4 })
  p.addQuadCurve({ x: 10.35, y: 5.75 }, { x: 10.35, y: 4.7 })
  p.addQuadCurve({ x: 7.9, y: 8 }, { x: 10.35, y: 7.8 })
  p.addQuadCurve({ x: 3.1, y: 8 }, { x: 5.5, y: 8.45 })
  p.addQuadCurve({ x: 0.65, y: 5.75 }, { x: 0.65, y: 7.8 })
  p.addQuadCurve({ x: 1.2, y: 4 }, { x: 0.65, y: 4.7 }).closeSubpath()
})

// The reverse winding leaves the eyes transparent on every calendar tile color.
function cutoutEye(path: Path2D, x: number, y: number, rise: number) {
  const left = x - 0.7, right = x + 0.7
  path.move({ x: right, y })
  path.addCurve({ x: left, y }, { x: right, y: y - rise }, { x: left, y: y - rise })
  path.addCurve({ x: right, y }, { x: left, y: y + rise }, { x: right, y: y + rise }).closeSubpath()
}

const workMark = new Path2D(p => {
  p.addPath(workOutline)
  cutoutEye(p, 3.75, 5.4, 1.35)
  cutoutEye(p, 7.25, 5.4, 1.35)
})

const codeMark = new Path2D(p => {
  p.move({ x: 1, y: 4.15 })
  p.addQuadCurve({ x: 2.9, y: 1.25 }, { x: 0.2, y: 0.35 })
  p.addQuadCurve({ x: 4.1, y: 2.4 }, { x: 3.55, y: 1.65 })
  p.addQuadCurve({ x: 6.9, y: 2.4 }, { x: 5.5, y: 1.65 })
  p.addQuadCurve({ x: 8.1, y: 1.25 }, { x: 7.45, y: 1.65 })
  p.addQuadCurve({ x: 10, y: 4.15 }, { x: 10.8, y: 0.35 })
  p.addQuadCurve({ x: 10.35, y: 5.85 }, { x: 10.35, y: 4.85 })
  p.addQuadCurve({ x: 7.35, y: 8.05 }, { x: 10.2, y: 8.35 })
  p.addQuadCurve({ x: 5.5, y: 6.75 }, { x: 6.15, y: 7.9 })
  p.addQuadCurve({ x: 3.65, y: 8.05 }, { x: 4.85, y: 7.9 })
  p.addQuadCurve({ x: 0.65, y: 5.85 }, { x: 0.8, y: 8.35 })
  p.addQuadCurve({ x: 1, y: 4.15 }, { x: 0.65, y: 4.85 }).closeSubpath()
  cutoutEye(p, 3.75, 5.4, 1)
  cutoutEye(p, 7.25, 5.4, 1)
})

export function CalendarSourceMark({ source, activityOnly = false }: { source: CheckinSource; activityOnly?: boolean }) {
  const mark = activityOnly ? <PathShape path={workOutline} frame={calendarMarkGrid}
    stroke={{ shapeStyle: calendarInk.activity, strokeStyle: { lineWidth: 0.85, lineJoin: "round" } }} /> :
    <PathShape path={source === "work" ? workMark : codeMark} frame={calendarMarkGrid} fill={calendarInk[source]} />
  return <ZStack frame={calendarMarkFrame} accessibilityHidden>
    <ZStack frame={calendarMarkGrid} scaleEffect={0.86}>{mark}</ZStack>
  </ZStack>
}
