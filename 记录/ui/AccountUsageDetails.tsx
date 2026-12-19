import { Circle, GeometryReader, HStack, RoundedRectangle, Text, VStack, ZStack, useState } from "scripting"
import type { AccountSlice } from "./accountUsage"
import { palette } from "./DashboardTheme"

const colors = [
  "#54B88A", "#4F95D8", "#E6954C", "#DF6B6B", "#9A7CE0", "#45B5C4", "#DF74A5", "#8B95A5",
] as const
const tint = (slice: AccountSlice) => colors[slice.color % colors.length]
const modelName = (slice: AccountSlice) => slice.category.replace(/^raccoon:/, "")

export function AccountUsageDetails({ slices }: { slices?: AccountSlice[] }) {
  const [revealed, setRevealed] = useState(false)
  const reveal = () => {
    if (revealed) return
    const update = () => setRevealed(true)
    try { void withAnimation(Animation.spring({ duration: 0.55, bounce: 0.12 }), update).catch(update) }
    catch { update() }
  }
  if (!slices?.length) return <Text font={11.5} foregroundStyle={palette.muted}>近 7 天暂无本机调用记录</Text>
  const total = slices.reduce((sum, slice) => sum + slice.value, 0)
  const maxVal = Math.max(1, ...slices.map(slice => slice.value))
  return <VStack alignment="leading" spacing={8} frame={{ maxWidth: "infinity", alignment: "leading" }} onAppear={reveal}>
    <HStack spacing={6} frame={{ maxWidth: "infinity", alignment: "leading" }}>
      <Text font={11} fontWeight="medium" foregroundStyle={palette.muted} frame={{ maxWidth: "infinity", alignment: "leading" }}>模型分布</Text>
      <Text font={11} fontWeight="semibold" monospacedDigit foregroundStyle={palette.ink}
        contentTransition="numericText">{`共 ${total.toLocaleString("zh-CN")} 次`}</Text>
    </HStack>
    <VStack frame={{ maxWidth: "infinity", height: 7 }}
      background={{ style: palette.well, shape: "capsule" }}>
      <GeometryReader>{({ size }) => {
        const gap = slices.length > 1 ? 2 : 0
        const avail = Math.max(0, size.width - gap * Math.max(0, slices.length - 1))
        return <HStack spacing={gap} frame={{ width: size.width, height: 7, alignment: "leading" }}
          scaleEffect={{ x: revealed ? 1 : 0.02, y: 1, anchor: "leading" }}
          animation={{ animation: Animation.spring({ duration: 0.55, bounce: 0.14 }), value: revealed }}>
          {slices.map(slice => <RoundedRectangle key={slice.category} cornerRadius={3.5} fill={tint(slice)}
            frame={{ width: Math.max(3, avail * slice.value / Math.max(1, total)), height: 7 }} />)}
        </HStack>
      }}</GeometryReader>
    </VStack>
    <VStack alignment="leading" spacing={6} frame={{ maxWidth: "infinity", alignment: "leading" }}>
      {slices.map((slice, index) => {
        const share = +(100 * slice.value / Math.max(1, total)).toFixed(1)
        const ratio = slice.value / maxVal
        const delay = 0.06 + Math.min(index, 8) * 0.045
        return <VStack key={slice.category} alignment="leading" spacing={3}
          opacity={revealed ? 1 : 0} offset={{ x: 0, y: revealed ? 0 : 4 }}
          animation={{ animation: Animation.easeOut(0.32).delay(delay), value: revealed }}
          accessibilityElement="ignore" accessibilityLabel={`${modelName(slice)}，近 7 天共 ${slice.value} 次，占比 ${share}%`}>
          <HStack spacing={6} frame={{ maxWidth: "infinity", alignment: "leading" }}>
            <Circle frame={{ width: 6.5, height: 6.5 }} fill={tint(slice)} accessibilityHidden />
            <Text font={11.5} fontWeight="medium" foregroundStyle={palette.ink} lineLimit={1} minScaleFactor={0.8}
              frame={{ maxWidth: "infinity", alignment: "leading" }}>{modelName(slice)}</Text>
            <Text font={11} fontWeight="semibold" monospacedDigit foregroundStyle={palette.ink}>{`${slice.value}`}</Text>
            <Text font={10.5} monospacedDigit foregroundStyle={palette.muted} frame={{ minWidth: 38, alignment: "trailing" }}>{`${share}%`}</Text>
          </HStack>
          <VStack frame={{ maxWidth: "infinity", height: 3.5 }} background={{ style: palette.well, shape: "capsule" }}>
            <GeometryReader>{({ size }) => <ZStack alignment="leading" frame={{ width: size.width, height: 3.5 }}>
              <RoundedRectangle cornerRadius={2} fill={tint(slice)} opacity={0.85}
                frame={{ width: Math.max(4, size.width * ratio), height: 3.5 }}
                scaleEffect={{ x: revealed ? 1 : 0.02, y: 1, anchor: "leading" }}
                animation={{ animation: Animation.spring({ duration: 0.5, bounce: 0.12 }).delay(delay), value: revealed }} />
            </ZStack>}</GeometryReader>
          </VStack>
        </VStack>
      })}
    </VStack>
  </VStack>
}
