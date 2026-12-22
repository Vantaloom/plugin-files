// 审查页的两样小状态（模块级，切走再切回来还在）：
//   · 每个拉取请求的审查页现在是「信息」还是「对话」；
//   · 在信息页里「加到对话」了几段（段落本身经 insertIntoComposer 交给对话插件，输入框没挂着时它先攒着；这里只记个数，
//     「对话」那个按钮上显示，切过去就清零）。

import * as React from "react"

export type ReviewMode = "info" | "chat"

const listeners = new Set<() => void>()
const modes = new Map<number, ReviewMode>()
const pending = new Map<string, number>()

function emit() {
  for (const listener of [...listeners]) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function setReviewMode(number: number, mode: ReviewMode): void {
  if (modes.get(number) === mode) return
  modes.set(number, mode)
  emit()
}

/** 默认是「信息」（审查主要是看）。 */
export function useReviewMode(number: number): ReviewMode {
  const get = React.useCallback(() => modes.get(number) ?? "info", [number])
  return React.useSyncExternalStore(subscribe, get, get)
}

export function addPending(conversationId: string): number {
  const count = (pending.get(conversationId) ?? 0) + 1
  pending.set(conversationId, count)
  emit()
  return count
}

export function clearPending(conversationId: string): void {
  if (!pending.has(conversationId)) return
  pending.delete(conversationId)
  emit()
}

export function clearReviewStore(): void {
  if (modes.size === 0 && pending.size === 0) return
  modes.clear()
  pending.clear()
  emit()
}

export function usePendingCount(conversationId: string): number {
  const get = React.useCallback(() => pending.get(conversationId) ?? 0, [conversationId])
  return React.useSyncExternalStore(subscribe, get, get)
}
