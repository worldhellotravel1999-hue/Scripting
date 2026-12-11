// Share concurrent reads by key; a post-mutation read waits for older reads.
export function createSharedRefresh<T>(read: (key: string) => Promise<T>) {
  const pending = new Map<string, Promise<T>>()
  function refresh(key: string): Promise<T> {
    const existing = pending.get(key)
    if (existing) return existing
    const request = Promise.resolve().then(() => read(key)).finally(() => pending.delete(key))
    pending.set(key, request)
    return request
  }
  async function afterMutation(key: string): Promise<T> {
    const existing = pending.get(key)
    if (existing) { try { await existing } catch { /* Retry with a fresh read. */ } }
    return refresh(key)
  }
  return { refresh, afterMutation }
}
