import { decodeStringList, useUiState } from "@vantaloom/plugin-sdk/plugins/settings/api"
import * as React from "react"
import { toast } from "@vantaloom/ui/components/sonner"

import { useMachines } from "@vantaloom/plugin-sdk/plugins/shell/api"
import {
  baseNameOf,
  type FsEntry,
  joinPath,
  type MachineRef,
  parentPath,
  useDirectory,
  useDirectoryError,
  useDirectoryLoading,
  useMachineFiles,
} from "../modules/machine-files/api"
import { useT } from "@vantaloom/plugin-sdk/shared/i18n"

import type { FilePickerOptions, FilePickerResult } from "@vantaloom/plugin-sdk/shared/file-picker"
import { NS } from "./i18n"
import {
  compareEntries,
  initialTab,
  isAbsolute,
  normalizePath,
  pathsOf,
  quotePaths,
  type SortKey,
  type TabState,
} from "./path-utils"
import { resolveTypedEntry, selectedTargets, selectionAction } from "./selection"

export function usePickerSession(
  options: FilePickerOptions,
  onDone: (result: FilePickerResult | null) => void
) {
  const _t = useT(NS)
  const files = useMachineFiles()
  const machines = useMachines()
  const self = machines.find((machine) => machine.isSelf) ?? machines[0]!
  const [machineId, setMachineId] = React.useState(
    () => (machines.find((machine) => machine.id === options.machine && machine.online) ?? self).id
  )
  const machine = machines.find((item) => item.id === machineId) ?? self
  const ref = React.useMemo<MachineRef>(
    () => ({ id: machine.isSelf ? "local" : machine.id, os: machine.os }),
    [machine.id, machine.isSelf, machine.os]
  )
  const separator = files.separator(ref)
  const root = files.root(ref)
  const homePath = files.home(ref)
  const folderMode = options.mode === "folder"
  const multiple = Boolean(options.multiple)
  const filters = options.filters?.length ? options.filters : [{ label: _t("filter.all"), extensions: ["*"] }]

  const [tabs, setTabs] = React.useState<Record<string, TabState>>({})
  const startsHere = Boolean(options.path) && (options.machine ?? self.id) === machine.id
  const prefs = { namespace: "builtin.machine-files.picker", backendOnly: true }
  const [directories, setDirectories] = useUiState(prefs, "recent",
    (raw): Record<string, string[]> => raw && typeof raw === "object" ? raw as Record<string, string[]> : {})
  const prior = decodeStringList(directories[machine.id])
  const initial = initialTab(startsHere ? options.path! : homePath)
  const savedTab = tabs[machine.id]
  const tab = savedTab ?? { ...initial, recent: [...new Set([...initial.recent, ...prior])] }

  const update = React.useCallback(
    (patch: Partial<TabState> | ((current: TabState) => Partial<TabState>)) =>
      setTabs((prev) => {
        const current = prev[machine.id] ?? tab
        const next = typeof patch === "function" ? patch(current) : patch
        return { ...prev, [machine.id]: { ...current, ...next } }
      }),
    [machine.id, tab]
  )

  // Hydrate initial home folder once remote node metadata finishes loading
  React.useEffect(() => {
    if (startsHere || !homePath) return
    const saved = tabs[machine.id]
    if (saved && (saved.back.length > 0 || (saved.path !== "" && saved.path !== "/"))) return
    if (saved && saved.path !== homePath) {
      setTabs((prev) => ({
        ...prev,
        [machine.id]: { ...saved, path: homePath, recent: [homePath] },
      }))
    }
  }, [homePath, machine.id, startsHere, tabs])

  const [sort, writeSort] = useUiState(prefs, "sort", (raw): { key: SortKey; desc: boolean } => {
    const value = raw as { key: SortKey; desc: boolean } | undefined
    return value && ["name", "modified", "type", "size"].includes(value.key) ? value : { key: "name", desc: false }
  })
  const [view, writeView] = useUiState(prefs, "view", (v): "details" | "icons" => v === "icons" ? v : "details")
  const [showNav, writeNav] = useUiState(prefs, "nav", v => v !== false)
  const [showPreview, writePreview] = useUiState(prefs, "preview", v => v === true)
  const setSort = asSetter(writeSort)
  const setView = asSetter(writeView)
  const setShowNav = asSetter(writeNav)
  const setShowPreview = asSetter(writePreview)
  const [viewMenuOpen, setViewMenuOpen] = React.useState(false)
  const [filterIndex, setFilterIndex] = React.useState(0)
  const filter = filters[filterIndex] ?? filters[0]!
  const pathFieldRef = React.useRef<HTMLInputElement>(null)

  const listing = useDirectory(ref, tab.path)
  const dirLoading = useDirectoryLoading(ref, tab.path)
  const dirError = useDirectoryError(ref, tab.path)
  const places = files.places(ref)
  const up = parentPath(separator, tab.path)

  const forgetDirectory = React.useCallback((path: string, nextPath?: string) => {
    setDirectories((old) => {
      const recent = decodeStringList(old[machine.id])
      return recent.includes(path)
        ? { ...old, [machine.id]: recent.filter((item) => item !== path) }
        : old
    })
    update((current) => ({
      recent: current.recent.filter((item) => item !== path),
      back: current.back.filter((item) => item !== path),
      forward: current.forward.filter((item) => item !== path),
      ...(nextPath === undefined ? {} : {
        path: nextPath, selected: [], anchor: null, typed: null, renaming: null,
      }),
    }))
  }, [machine.id, setDirectories, update])

  const refreshCurrent = React.useCallback(() => {
    files.refresh(ref, tab.path)
    update((current) => ({
      selected: current.selected,
      typed: null,
      renaming: null,
    }))
  }, [files, ref, tab.path, update])

  React.useEffect(() => {
    files.refresh(ref, tab.path)
    const onFocus = () => files.refresh(ref, tab.path)
    const onVis = () => {
      if (document.visibilityState === "visible") files.refresh(ref, tab.path)
    }
    window.addEventListener("focus", onFocus)
    document.addEventListener("visibilitychange", onVis)
    return () => {
      window.removeEventListener("focus", onFocus)
      document.removeEventListener("visibilitychange", onVis)
    }
  }, [files, ref, tab.path])

  React.useEffect(() => {
    if (listing !== undefined) {
      const existingPaths = new Set(listing.map((e) => e.path))
      if (tab.selected.some((p) => !existingPaths.has(p))) {
        update((cur) => ({
          selected: cur.selected.filter((p) => existingPaths.has(p)),
        }))
      }
      return
    }
    const fallback = up ?? files.home(ref)
    if (fallback !== tab.path) {
      forgetDirectory(tab.path, fallback)
    }
  }, [files, listing, ref, tab.path, tab.selected, up, update, forgetDirectory])

  const visible = React.useMemo(() => {
    const query = tab.query.trim().toLowerCase()
    const allowAll = filter.extensions.includes("*")
    return (listing ?? [])
      .filter((entry) => (folderMode ? entry.kind !== "file" : true))
      .filter(
        (entry) =>
          entry.kind !== "file" ||
          allowAll ||
          filter.extensions.some((ext) => entry.name.toLowerCase().endsWith(`.${ext.toLowerCase()}`))
      )
      .filter((entry) => !query || entry.name.toLowerCase().includes(query))
      .sort((a, b) => compareEntries(a, b, sort.key, sort.desc))
  }, [listing, folderMode, filter, tab.query, sort])

  const selectedEntries = visible.filter((entry) => tab.selected.includes(entry.path))
  const targets = selectedTargets(selectedEntries, folderMode)
  const derivedPath = targets.length
    ? quotePaths(targets.map((entry) => entry.path))
    : folderMode
      ? tab.path
      : ""
  const pathText = tab.typed ?? derivedPath
  const currentName = baseNameOf(separator, tab.path, root.label)

  const pending = React.useRef<AbortController | null>(null)
  React.useLayoutEffect(() => () => pending.current?.abort(), [
    machine.id, tab.path, savedTab?.selected, tab.typed, tab.query, filterIndex,
  ])
  const beginAction = () => {
    pending.current?.abort()
    pending.current = new AbortController()
    return pending.current.signal
  }
  const loadDirectory = (path: string) => files.loadDirectory(ref, path)
  const reportReadError = (signal: AbortSignal, err: unknown) => {
    if (!signal.aborted) toast.error(_t("error.readFailed", { message: err instanceof Error ? err.message : String(err) }))
  }
  const navigate = async (path: string, how: "push" | "back" | "forward" = "push") => {
    const signal = beginAction()
    if (path === tab.path) {
      update({ editingAddress: false })
      return
    }
    try {
      const entries = await loadDirectory(path)
      if (signal.aborted) return
      if (entries === undefined) {
        forgetDirectory(path)
        toast.error(_t("error.notFound", { path }))
        return
      }
    } catch (err) {
      reportReadError(signal, err)
      return
    }
    setDirectories(old => ({ ...old, [machine.id]: [path, ...decodeStringList(old[machine.id]).filter(p => p !== path)].slice(0, 10) }))
    update((current) => ({
      path,
      back: how === "back" ? current.back.slice(0, -1) : [...current.back, current.path],
      forward: how === "back" ? [current.path, ...current.forward] : how === "forward" ? current.forward.slice(1) : [],
      recent: [path, ...current.recent.filter((item) => item !== path)].slice(0, 10),
      selected: [],
      anchor: null,
      query: "",
      typed: null,
      renaming: null,
      editingAddress: false,
    }))
  }

  const goBack = () => {
    const target = tab.back[tab.back.length - 1]
    if (target !== undefined) navigate(target, "back")
  }
  const goForward = () => {
    const target = tab.forward[0]
    if (target !== undefined) navigate(target, "forward")
  }
  const goUp = () => {
    if (up !== null) navigate(up)
  }

  const finish = (paths: string[]) => {
    pending.current?.abort()
    onDone({ machine: machine.isSelf ? "local" : machine.id, machineName: machine.name, paths })
  }

  const openEntry = (entry: FsEntry) => {
    if (entry.kind === "file") finish([entry.path])
    else navigate(entry.path)
  }

  const applySelection = (entries: Pick<FsEntry, "path" | "kind">[]) => {
    const action = selectionAction(entries, folderMode)
    switch (action?.kind) {
      case "finish": finish(action.paths); break
      case "navigate": void navigate(action.path); break
      case "need-folder": toast.error(_t("error.needFolder")); break
      case "need-file": toast.error(_t("error.needFile")); break
    }
  }
  const confirm = async () => {
    const signal = beginAction()
    if (tab.typed === null && targets.length) {
      applySelection(targets)
      return
    }
    const typed = pathsOf(pathText)
    if (typed.length === 0) return
    const paths = typed.map((text) =>
      normalizePath(separator, isAbsolute(separator, text) ? text : joinPath(separator, tab.path, text))
    )
    try {
      const found = await Promise.all(paths.map((path) =>
        resolveTypedEntry(path, parentPath(separator, path), separator === "\\", loadDirectory)
      ))
      if (signal.aborted) return
      const entries = found.filter((entry) => entry !== undefined)
      if (entries.length !== paths.length) {
        toast.error(_t("error.notFound", { path: typed[found.indexOf(undefined)]! }))
        return
      }
      applySelection(entries)
    } catch (err) {
      reportReadError(signal, err)
    }
  }
  const canConfirm = (tab.typed === null && targets.length > 0) || pathsOf(pathText).length > 0

  const select = (entry: FsEntry, event: React.MouseEvent | null) => {
    const paths = visible.map((item) => item.path)
    update((current) => {
      if (multiple && event && (event.ctrlKey || event.metaKey)) {
        const has = current.selected.includes(entry.path)
        return {
          selected: has ? current.selected.filter((path) => path !== entry.path) : [...current.selected, entry.path],
          anchor: entry.path,
          typed: null,
        }
      }
      if (multiple && event?.shiftKey && current.anchor && paths.includes(current.anchor)) {
        const [from, to] = [paths.indexOf(current.anchor), paths.indexOf(entry.path)].sort((a, b) => a - b)
        return { selected: paths.slice(from, to! + 1), typed: null }
      }
      return { selected: [entry.path], anchor: entry.path, typed: null }
    })
  }

  const canCreate = !(tab.path === root.path && separator === "\\")
  const newFolder = () => {
    if (!canCreate) return
    const entry = files.mkdir(ref, tab.path, _t("newFolder.name"))
    update({ selected: [entry.path], anchor: entry.path, renaming: entry.path, typed: null, query: "" })
  }

  const renameTarget = selectedEntries.length === 1 && selectedEntries[0]!.kind !== "drive" ? selectedEntries[0]! : null
  const commitRename = (entry: FsEntry, name: string) => {
    const next = name.trim()
    if (!next || next === entry.name) {
      update({ renaming: null })
      return
    }
    const renamed = files.rename(ref, entry.path, next)
    if (!renamed) {
      toast.error(_t("error.exists", { name: next }))
      return
    }
    update({ renaming: null, selected: [renamed.path], anchor: renamed.path, typed: null })
  }

  const onListKey = (event: React.KeyboardEvent) => {
    if (event.key === "F5") {
      event.preventDefault()
      refreshCurrent()
      return
    }
    if (tab.renaming) return
    const index = visible.findIndex((entry) => entry.path === tab.selected[tab.selected.length - 1])
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      const next = visible[Math.max(0, Math.min(visible.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))]
      if (next) select(next, null)
    } else if (event.key === "Enter") {
      event.preventDefault()
      const entry = visible[index]
      if (entry && selectedEntries.length === 1) {
        if (entry.kind === "file") confirm()
        else navigate(entry.path)
      } else confirm()
    } else if (event.key === "Backspace") {
      event.preventDefault()
      goUp()
    } else if (event.key === "F2" && renameTarget) {
      event.preventDefault()
      update({ renaming: renameTarget.path })
    } else if (multiple && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      event.preventDefault()
      update({ selected: visible.map((entry) => entry.path), typed: null })
    }
  }

  const title = options.title ?? (folderMode ? _t("title.folder") : _t("title.open"))
  const recent = tab.recent.filter((path) => path !== tab.path)

  return {
    machines,
    machine,
    setMachineId,
    separator,
    root,
    folderMode,
    multiple,
    filters,
    filter,
    filterIndex,
    setFilterIndex,
    tab,
    update,
    sort,
    setSort,
    view,
    setView,
    showNav,
    setShowNav,
    showPreview,
    setShowPreview,
    viewMenuOpen,
    setViewMenuOpen,
    pathFieldRef,
    places,
    dirLoading,
    dirError,
    up,
    visible,
    selectedEntries,
    pathText,
    currentName,
    canCreate,
    canConfirm,
    renameTarget,
    title,
    recent,
    refreshCurrent,
    navigate,
    goBack,
    goForward,
    goUp,
    openEntry,
    confirm,
    select,
    newFolder,
    commitRename,
    onListKey,
  }
}

function asSetter<T>(write: (change: (prev: T) => T) => void): React.Dispatch<React.SetStateAction<T>> {
  return next => write(prev => typeof next === "function" ? (next as (prev: T) => T)(prev) : next)
}
