import * as React from "react"
import { decodeStringList, useUiState } from "@vantaloom/plugin-sdk/plugins/settings/api"

const panels = { namespace: "builtin.workspace-files.panels", backendOnly: true }
export type FilePanelMode = "quick" | "search"
type Entry = { group: string; mode?: FilePanelMode | null; recent?: readonly string[] }
function entries(raw: unknown): Entry[] {
  return Array.isArray(raw) ? raw.filter(item => typeof item?.group === "string") : []
}

function usePanel(group: string) {
  const [rows, update] = useUiState(panels, "files", entries)
  const change = React.useCallback((patch: (old: Entry) => Partial<Entry>) => {
    update(list => {
      const old = list.find(row => row.group === group) ?? { group }
      return [...list.filter(row => row.group !== group), { ...old, ...patch(old) }].slice(-64)
    })
  }, [group, update])
  return [rows.find(row => row.group === group), change] as const
}

export function useFilePanelMode(group: string) {
  const [row, change] = usePanel(group)
  const set = React.useCallback((mode: FilePanelMode | null) => change(() => ({ mode })), [change])
  return [row?.mode ?? null, set] as const
}

export function useRecentFiles(group: string) {
  const [row] = usePanel(group)
  return decodeStringList(row?.recent)
}

export function useNoteOpened(group: string, path: string, active: boolean) {
  const [, change] = usePanel(group)
  React.useEffect(() => {
    if (active && path) change(old => ({
      recent: [path, ...decodeStringList(old.recent).filter(item => item !== path)].slice(0, 20),
    }))
  }, [active, path, change])
}
