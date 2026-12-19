import { relationMarkers, relationScale, type ModelTotal, type RelationMarker } from "./modelUsageVisuals"

type Point = { x: number; y: number }
export type PlotMarker = RelationMarker & { anchor: Point; center: Point }
export type PlotSegment = { key: string; from: Point; to: Point }

const distance = (a: Point, b: Point) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2
const compareMarkers = (a: RelationMarker, b: RelationMarker) => a.x - b.x || a.y - b.y || a.key.localeCompare(b.key)

// Allow two columns even at the smallest supported width when searching for a free slot.
const step = 22, top = 18
function verticalLayout(measured: number, missing: number) {
  const plotHeight = Math.max(82, Math.ceil(measured / 2) * step + 12)
  const bottom = top + plotHeight, axisY = bottom + 18, missingY = bottom + 46
  const missingHeight = Math.ceil(missing / 2) * step
  return { plotHeight, bottom, axisY, missingY, missingHeight }
}

// Pure, pixel-based layout: lines keep their real values, only crowded logo tiles move.
// A leader joins a displaced tile to its exact sample. Missing credits use a separate rail.
export function relationPlot(rows: ModelTotal[], availableWidth: number) {
  const width = Number.isFinite(availableWidth) ? Math.max(128, availableWidth) : 256
  const left = width < 220 ? 44 : 54, right = 18
  const plotWidth = Math.max(1, width - left - right)
  const dot = width < 220 ? 15 : 16
  const source = relationMarkers(rows)
  const measured = source.filter(marker => !marker.missing).sort(compareMarkers)
  const missing = source.filter(marker => marker.missing).sort(compareMarkers)
  const { plotHeight, bottom, axisY, missingY, missingHeight } = verticalLayout(measured.length, missing.length)
  const markers: PlotMarker[] = []

  function place(marker: RelationMarker, rail: boolean) {
    const anchor = { x: left + marker.x * plotWidth, y: rail ? missingY : bottom - marker.y * plotHeight }
    const yMin = rail ? missingY : top, yMax = rail ? missingY + missingHeight - step : bottom
    const free = (point: Point) => !markers.some(other => other.missing === rail &&
      Math.abs(point.x - other.center.x) < dot + 4 && Math.abs(point.y - other.center.y) < dot + 4)
    let center = anchor
    if (!free(center)) {
      const candidates: Point[] = []
      for (let y = yMin; y <= yMax; y += step) {
        for (let x = left; x <= width - right; x += step) candidates.push({ x, y })
        candidates.push({ x: width - right, y })
      }
      // Prefer the closest available slot, with deterministic output for equal coordinates.
      candidates.push({ x: anchor.x, y: yMax })
      candidates.sort((a, b) => distance(a, anchor) - distance(b, anchor) || a.y - b.y || a.x - b.x)
      center = candidates.find(free) ?? anchor
    }
    markers.push({ ...marker, anchor, center })
  }
  for (const marker of measured) place(marker, false)
  for (const marker of missing) place(marker, true)

  // X is request count, not time. Never join null credits to a real zero-cost sample.
  const segments: PlotSegment[] = []
  const known = markers.filter(marker => !marker.missing)
  for (let index = 1; index < known.length; index++) {
    const prior = known[index - 1], current = known[index]
    if (distance(prior.anchor, current.anchor) > 0.01)
      segments.push({ key: `${prior.key}:${current.key}`, from: prior.anchor, to: current.anchor })
  }

  // Only occupied rows on the missing-credit rail should extend the scrollable area.
  const height = missing.length
    ? markers.reduce((last, marker) => Math.max(last, marker.center.y), missingY) + 18
    : bottom + 30
  return { width, height, left, right, top, bottom, axisY, missingY, dot, plotWidth,
    scale: relationScale(rows), markers, segments }
}
