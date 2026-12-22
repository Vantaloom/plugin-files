import { DEFAULT_ERROR_RETRY_TTL_MS } from "./root-wire"

export class ErrorCooldownTracker {
  private readonly errorAt = new Map<string, number>()
  private readonly errorRetryTtlMs: number
  private readonly now: () => number

  constructor(errorRetryTtlMs = DEFAULT_ERROR_RETRY_TTL_MS, now: () => number = () => Date.now()) {
    this.errorRetryTtlMs = errorRetryTtlMs
    this.now = now
  }

  set(map: Map<string, string>, domain: string, key: string, err: unknown): void {
    map.set(key, err instanceof Error ? err.message : String(err))
    this.errorAt.set(`${domain}::${key}`, this.now())
  }

  delete(map: Map<string, string>, domain: string, key: string): void {
    map.delete(key)
    this.errorAt.delete(`${domain}::${key}`)
  }

  isCooling(map: Map<string, string>, domain: string, key: string): boolean {
    if (!map.has(key)) {
      this.errorAt.delete(`${domain}::${key}`)
      return false
    }
    const stampKey = `${domain}::${key}`
    const at = this.errorAt.get(stampKey)
    const nowMs = this.now()
    if (at === undefined) {
      this.errorAt.set(stampKey, nowMs)
      return true
    }
    if (nowMs - at < this.errorRetryTtlMs) {
      return true
    }
    map.delete(key)
    this.errorAt.delete(stampKey)
    return false
  }

  clearAll(maps: ReadonlyArray<Map<string, string>>): void {
    for (const m of maps) m.clear()
    this.errorAt.clear()
  }

  clearPrefix(prefix: string, pairs: ReadonlyArray<readonly [Map<string, string>, string]>): void {
    for (const [map, domain] of pairs) {
      for (const k of [...map.keys()]) {
        if (k.startsWith(prefix)) {
          this.delete(map, domain, k)
        }
      }
    }
  }
}
