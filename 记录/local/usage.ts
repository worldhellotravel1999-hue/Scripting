export type Usage = Record<string, unknown>

export const count = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined

export const creditCount = (value: unknown): number | undefined => {
  const parsed = typeof value === "string" && /^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()) ? Number(value) : value
  return count(parsed)
}

const object = (value: unknown): Usage | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Usage : undefined

export function mergeUsage(previous: Usage | undefined, sample: unknown): Usage | undefined {
  const incoming = object(sample)
  if (!incoming || !Object.keys(incoming).length) return previous
  const result: Usage = { ...previous }
  for (const [key, value] of Object.entries(incoming)) {
    if (value == null) continue
    if (key === "credit" && creditCount(value) === undefined) continue
    const details = object(value)
    result[key] = details ? { ...object(previous?.[key]), ...details } : value
  }
  return Object.keys(result).length ? result : undefined
}

export function finalizeUsage(usage: Usage): Usage {
  const input = count(usage.prompt_tokens)
  const output = count(usage.completion_tokens)
  return count(usage.total_tokens) == null && input != null && output != null && Number.isFinite(input + output)
    ? { ...usage, total_tokens: input + output } : usage
}

export function cacheHitTokens(usage: Usage | undefined): number | undefined {
  const candidates = [object(usage?.prompt_tokens_details)?.cached_tokens, usage?.prompt_cache_hit_tokens,
    usage?.cache_read_input_tokens, usage?.cached_tokens].map(count)
  return candidates.find(value => (value ?? 0) > 0) ?? candidates.find(value => value != null)
}

export function chatUsageChunk(result: Usage, requested: boolean): Usage | undefined {
  if (!requested || !object(result.usage)) return
  const { id, created, model, usage } = result
  return { id, object: "chat.completion.chunk", created, model, choices: [], usage }
}

export function responsesUsage(raw: unknown): Usage | null {
  const sample = object(raw)
  if (!sample) return null
  const usage = finalizeUsage(sample)
  const input = count(usage.prompt_tokens)
  const output = count(usage.completion_tokens)
  const total = count(usage.total_tokens)
  if (input == null || output == null || total == null) return null
  // Responses requires numeric detail fields; unreported breakdowns don't affect totals or local stats.
  return {
    input_tokens: input, output_tokens: output, total_tokens: total,
    input_tokens_details: { cached_tokens: cacheHitTokens(usage) ?? 0 },
    output_tokens_details: { reasoning_tokens: count(object(usage.completion_tokens_details)?.reasoning_tokens) ?? 0 },
  }
}
