export const calendarTileHeight = 26
export const calendarTileRadius = 7
export const calendarRowGap = 3
export const calendarWeekdayHeight = 15

export function calendarMonth(day: string) {
  const [year, month] = day.split("-").map(Number)
  const lead = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return { lead, days, weeks: Math.ceil((lead + days) / 7) }
}

export function calendarDates(day: string) {
  const { days } = calendarMonth(day)
  return Array.from({ length: days }, (_, index) => `${day.slice(0, 8)}${String(index + 1).padStart(2, "0")}`)
}

export function calendarGridHeight(weeks: number) {
  return calendarWeekdayHeight + weeks * (calendarTileHeight + calendarRowGap)
}
