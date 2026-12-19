import { PathShape, ZStack, type Color, type ShapeStyle } from "scripting"

// Both marks share a 26 pt drawing grid. The control owns the larger touch area.
const bounds = { width: 26, height: 26 }
const gradient = (top: Color, bottom: Color): ShapeStyle => ({
  gradient: [{ color: top, location: 0 }, { color: bottom, location: 1 }],
  startPoint: { x: 0.2, y: 0 }, endPoint: { x: 0.8, y: 1 },
})
const inactive = gradient("#B7BEB3", "#8A9387")

export function BackupMark({ active, size = 26 }: { active: boolean; size?: number }) {
  return <ZStack frame={bounds} scaleEffect={size / 26} accessibilityHidden>
    <PathShape frame={bounds} fill={active ? gradient("#8DB3C1", "#628696") : inactive} draw={p => {
      p.move({ x: 7, y: 21.8 })
      p.addCurve({ x: 5.8, y: 9.5 }, { x: -0.6, y: 21.8 }, { x: -1.6, y: 11.1 })
      p.addCurve({ x: 21.1, y: 10.6 }, { x: 7.2, y: 0.9 }, { x: 20, y: 1.1 })
      p.addCurve({ x: 19.6, y: 21.8 }, { x: 27.9, y: 12.4 }, { x: 26.5, y: 21.8 })
      p.closeSubpath()
    }} />
    <PathShape frame={bounds} fill={active ? gradient("rgba(98,134,150,0.10)", "#557786") : "rgba(120,130,118,0.22)"} draw={p => {
      p.move({ x: 3.6, y: 20.9 })
      p.addCurve({ x: 21.1, y: 10.6 }, { x: 12.4, y: 22 }, { x: 14.4, y: 9.6 })
      p.addCurve({ x: 19.6, y: 21.8 }, { x: 27.9, y: 12.4 }, { x: 26.5, y: 21.8 })
      p.addLine({ x: 7, y: 21.8 }).addQuadCurve({ x: 3.6, y: 20.9 }, { x: 5, y: 21.8 })
      p.closeSubpath()
    }} />
    <PathShape frame={bounds} stroke={{ shapeStyle: "#FFFFFF", strokeStyle: { lineWidth: 2.2, lineCap: "round", lineJoin: "round" } }} draw={p => {
      p.move({ x: 13, y: 18.2 }).addLine({ x: 13, y: 9.6 })
      p.move({ x: 9.4, y: 13.2 }).addLine({ x: 13, y: 9.6 }).addLine({ x: 16.6, y: 13.2 })
    }} />
  </ZStack>
}

export function RotationMark({ active, size = 26 }: { active: boolean; size?: number }) {
  const upper = active ? gradient("#8FB5C2", "#5F8795") : inactive
  const lower = active ? gradient("#7FA8B6", "#4F7787") : inactive
  return <ZStack frame={bounds} scaleEffect={size / 26} accessibilityHidden>
    {[upper, lower].map((fill, index) => <PathShape key={index} frame={bounds} fill={fill} rotationEffect={index * 180} draw={p => {
      // Taper both strokes into arrowheads, leaving a clear gap around the portrait.
      p.move({ x: 1.6, y: 12.1 })
      p.addCurve({ x: 20.7, y: 4.5 }, { x: 2.2, y: 2.5 }, { x: 13, y: -1.8 })
      p.addLine({ x: 22.7, y: 2.6 }).addQuadCurve({ x: 23.6, y: 3.1 }, { x: 23.6, y: 1.9 })
      p.addLine({ x: 23.2, y: 9.6 }).addQuadCurve({ x: 22.2, y: 10.3 }, { x: 23.2, y: 10.6 })
      p.addLine({ x: 15.9, y: 9 }).addQuadCurve({ x: 15.7, y: 8 }, { x: 14.9, y: 8.8 })
      p.addLine({ x: 18, y: 6.3 })
      p.addCurve({ x: 3.1, y: 12.4 }, { x: 12.7, y: 2.6 }, { x: 5.2, y: 5.1 })
      p.addQuadCurve({ x: 1.6, y: 12.1 }, { x: 2.1, y: 13.8 }).closeSubpath()
    }} />)}
    <PathShape frame={bounds} fill={active ? gradient("#3A6570", "#2E5460") : "#7B857A"} draw={p => {
      p.addEllipse({ x: 10.5, y: 7.9, width: 5, height: 5 })
      p.move({ x: 9, y: 17 }).addCurve({ x: 17, y: 17 }, { x: 9.2, y: 12.7 }, { x: 16.8, y: 12.7 })
      p.addQuadCurve({ x: 9, y: 17 }, { x: 13, y: 19.2 }).closeSubpath()
    }} />
  </ZStack>
}
