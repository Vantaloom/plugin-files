import type { FsEntry } from "../modules/machine-files/api"
import { compareText } from "@vantaloom/plugin-sdk/shared/collate"

export type SortKey = "name" | "modified" | "type" | "size"

/** Per-machine navigation & selection state inside the FilePicker dialog. */
export interface TabState {
  path: string
  back: string[]
  forward: string[]
  recent: string[]
  selected: string[]
  anchor: string | null
  query: string
  typed: string | null
  renaming: string | null
  editingAddress: boolean
}

export function initialTab(path: string): TabState {
  return {
    path,
    back: [],
    forward: [],
    recent: path ? [path] : [],
    selected: [],
    anchor: null,
    query: "",
    typed: null,
    renaming: null,
    editingAddress: false,
  }
}

export function pathsOf(text: string): string[] {
  const trimmed = text.trim()
  if (!trimmed) return []
  if (!trimmed.includes('"')) return [trimmed]
  return [...trimmed.matchAll(/"([^"]+)"/g)].map((match) => match[1]!.trim()).filter(Boolean)
}

export function quotePaths(paths: readonly string[]): string {
  return paths.length === 1 ? paths[0]! : paths.map((path) => `"${path}"`).join(" ")
}

export function isAbsolute(separator: "\\" | "/", text: string): boolean {
  return separator === "\\" ? /^[A-Za-z]:/.test(text) : text.startsWith("/")
}

export function normalizePath(separator: "\\" | "/", text: string): string {
  let path = text.trim()
  if (separator === "\\") {
    path = path.replace(/\//g, "\\")
    if (/^[A-Za-z]:\\?$/.test(path)) return `${path.slice(0, 2).toUpperCase()}\\`
    if (/^[A-Za-z]:/.test(path)) path = path[0]!.toUpperCase() + path.slice(1)
    return path.replace(/\\+$/, "")
  }
  return path.length > 1 ? path.replace(/\/+$/, "") : path
}

export function compareEntries(a: FsEntry, b: FsEntry, key: SortKey, desc: boolean): number {
  const kindA = a.kind === "file" ? 1 : 0
  const kindB = b.kind === "file" ? 1 : 0
  if (kindA !== kindB) return kindA - kindB
  let result = 0
  if (key === "modified") result = (a.modified ?? 0) - (b.modified ?? 0)
  else if (key === "size") result = (a.size ?? -1) - (b.size ?? -1)
  else if (key === "type") result = compareText(a.type, b.type)
  if (result === 0) result = compareText(a.name, b.name, "zh-CN", { numeric: true })
  return desc ? -result : result
}
