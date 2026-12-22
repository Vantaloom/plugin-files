// 文件标签页左侧面板开着哪一页（每个标签页组 = 会话各记一份）：在面板里点一个文件是「在这个标签里换成它」
// ——换的是一个新标签实例，面板开着、停在哪一页得跟着过去。顺带记这一组最近打开过的文件（「速览」的「最近」用）。

import * as React from "react"

export type FilePanelMode = "quick" | "search"

const modes = new Map<string, FilePanelMode | null>()
const recents = new Map<string, readonly string[]>()
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const EMPTY: readonly string[] = []

export function useFilePanelMode(groupId: string): [FilePanelMode | null, (mode: FilePanelMode | null) => void] {
  const get = React.useCallback(() => modes.get(groupId) ?? null, [groupId])
  const mode = React.useSyncExternalStore(subscribe, get, get)
  const set = React.useCallback(
    (next: FilePanelMode | null) => {
      if ((modes.get(groupId) ?? null) === next) return
      modes.set(groupId, next)
      emit()
    },
    [groupId]
  )
  return [mode, set]
}

/** 这一组最近打开过的文件（新的在前，最多 20 个）。 */
export function useRecentFiles(groupId: string): readonly string[] {
  const get = React.useCallback(() => recents.get(groupId) ?? EMPTY, [groupId])
  return React.useSyncExternalStore(subscribe, get, get)
}

export function noteOpened(groupId: string, path: string): void {
  const list = recents.get(groupId) ?? EMPTY
  if (list[0] === path) return
  recents.set(groupId, [path, ...list.filter((entry) => entry !== path)].slice(0, 20))
  emit()
}

export function clearFilePanelStore(): void {
  if (modes.size === 0 && recents.size === 0) return
  modes.clear()
  recents.clear()
  emit()
}
