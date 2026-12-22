// 「定位到这一项」的请求：事件可能在卡片还没挂上时就来了（刚点开卡片），所以记下来，卡片挂上 / 请求变了时照做。

import * as React from "react"

interface RevealRequest {
  path: string
  seq: number
}

let current: RevealRequest | null = null
const listeners = new Set<() => void>()

export function requestReveal(path: string): void {
  current = { path, seq: (current?.seq ?? 0) + 1 }
  for (const listener of listeners) listener()
}

export function clearRevealRequest(): void {
  if (current === null) return
  current = null
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useRevealRequest(): RevealRequest | null {
  return React.useSyncExternalStore(subscribe, () => current, () => null)
}
