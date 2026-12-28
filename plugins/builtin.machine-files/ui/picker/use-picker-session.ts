import { decodeStringList, useUiState } from "@vantaloom/plugin-sdk/plugins/settings/api"
import * as React from "react"
import { toast } from "@vantaloom/ui/components/sonner"
import { copyTextToClipboard } from "@vantaloom/ui/lib/clipboard"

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
import { findPlace } from "../files/favorite-places"
import { useT } from "@vantaloom/plugin-sdk/shared/i18n"

import type { FilePickerOptions, FilePickerResult } from "@vantaloom/plugin-sdk/shared/file-picker"
import { NS } from "./i18n"
import { type MenuId, menuGroups, type MenuTarget } from "./menu-items"
import type { PickerMenu } from "./picker-context-menu"
import { typeAhead, typeAheadIndex } from "./type-ahead"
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
  const tab = tabs[machine.id] ?? { ...initial, recent: [...new Set([...initial.recent, ...prior])] }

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
  // 收藏变了目录内容不变，导航窗格要单独订阅。
  const getPlaces = React.useCallback(() => files.places(ref), [files, ref])
  const places = React.useSyncExternalStore(files.subscribe, getPlaces, getPlaces)
  const up = parentPath(separator, tab.path)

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
    if (fallback && fallback !== tab.path) {
      update({ path: fallback, selected: [], anchor: null, typed: null, renaming: null })
    }
  }, [files, listing, ref, tab.path, tab.selected, up, update])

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
  const pickable = selectedEntries.filter((entry) => (folderMode ? entry.kind !== "file" : entry.kind === "file"))
  const derivedPath = pickable.length
    ? quotePaths(pickable.map((entry) => entry.path))
    : folderMode
      ? tab.path
      : ""
  const pathText = tab.typed ?? derivedPath
  const currentName = baseNameOf(separator, tab.path, root.label)

  const navigate = (path: string, how: "push" | "back" | "forward" = "push") => {
    if (path === tab.path) {
      update({ editingAddress: false })
      return
    }
    if (!files.list(ref, path)) {
      toast.error(_t("error.notFound", { path }))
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

  const lookup = (path: string): FsEntry | undefined => {
    if (files.list(ref, path)) {
      return { name: baseNameOf(separator, path, root.label), path, kind: "folder", type: _t("type.folder") }
    }
    const parent = parentPath(separator, path)
    return files.list(ref, parent ?? root.path)?.find((entry) => entry.path === path)
  }

  const finish = (paths: string[]) =>
    onDone({ machine: machine.isSelf ? "local" : machine.id, machineName: machine.name, paths })

  const openEntry = (entry: FsEntry) => {
    if (entry.kind === "file") finish([entry.path])
    else navigate(entry.path)
  }

  const confirm = () => {
    const typed = pathsOf(pathText)
    if (typed.length === 0) return
    const targets = typed.map((text) =>
      isAbsolute(separator, text) ? normalizePath(separator, text) : joinPath(separator, tab.path, text)
    )
    const found = targets.map((path) => lookup(path))
    const missing = typed.find((_, index) => !found[index])
    if (missing) {
      toast.error(_t("error.notFound", { path: missing }))
      return
    }
    const entries = found as FsEntry[]
    if (folderMode) {
      if (entries.some((entry) => entry.kind === "file")) {
        toast.error(_t("error.needFolder"))
        return
      }
      finish(entries.map((entry) => entry.path))
      return
    }
    if (entries.length === 1 && entries[0]!.kind !== "file") {
      navigate(entries[0]!.path)
      return
    }
    if (entries.some((entry) => entry.kind !== "file")) {
      toast.error(_t("error.needFile"))
      return
    }
    finish(entries.map((entry) => entry.path))
  }
  const canConfirm = pathsOf(pathText).length > 0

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

  const typeBuffer = React.useRef({ text: "", at: 0 })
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
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault()
      typeBuffer.current = typeAhead(typeBuffer.current, event.key, event.timeStamp)
      const match = visible[typeAheadIndex(visible.map((entry) => entry.name), index, typeBuffer.current.text)]
      if (!match) return
      select(match, null)
      event.currentTarget.querySelector(`[data-path="${CSS.escape(match.path)}"]`)?.scrollIntoView({ block: "nearest" })
    }
  }

  // 收藏的对象：选中了一个文件夹就是它，否则是当前文件夹。
  const favoritePath = selectedEntries.length === 1 && selectedEntries[0]!.kind !== "file"
    ? selectedEntries[0]!.path
    : tab.path
  const favoritePlace = findPlace(places, favoritePath)
  // 自带位置和磁盘已经在导航窗格里，不能再收藏。
  const favoriteState = (path: string): "add" | "remove" | null => {
    if (!files.addFavorite || !files.removeFavorite || path === root.path) return null
    const place = findPlace(places, path)
    if (!place) return "add"
    return place.favorite ? "remove" : null
  }
  const canFavorite = favoriteState(favoritePath) !== null

  const favoriteFailed = (error: unknown) =>
    void toast.error(_t("error.favorite", { message: error instanceof Error ? error.message : String(error) }))
  const removeFavorite = (placeId: string) => {
    files.removeFavorite?.(ref, placeId).catch(favoriteFailed)
  }
  const addFavorite = (path: string) => {
    files.addFavorite?.(ref, path).catch(favoriteFailed)
  }
  const toggleFavorite = () => {
    if (!canFavorite) return
    if (favoritePlace) removeFavorite(favoritePlace.id)
    else addFavorite(favoritePath)
  }

  const copy = (text: string) => {
    const failed = () => void toast.error(_t("error.copy"))
    void copyTextToClipboard(text).then((ok) => (ok ? undefined : failed()), failed)
  }

  const openInSystem = (path: string) => {
    files.openWithSystem(ref, path).catch((error: unknown) =>
      void toast.error(_t("error.openSystem", { message: error instanceof Error ? error.message : String(error) })))
  }

  const menuFor = (target: MenuTarget): PickerMenu => {
    const paths = target.type === "entries" ? target.entries.map((entry) => entry.path) : [target.path]
    const path = paths[0]!
    const run: Record<MenuId, () => void> = {
      open: () => navigate(path),
      choose: () => finish([path]),
      openWithSystem: () => openInSystem(path),
      openInManager: () => openInSystem(path),
      newFolder,
      addFavorite: () => addFavorite(path),
      removeFavorite: () => {
        const place = findPlace(places, path)
        if (place) removeFavorite(place.id)
      },
      rename: () => update({ renaming: path }),
      refresh: refreshCurrent,
      copyName: () => copy(paths.map((item) => baseNameOf(separator, item, root.label)).join("\n")),
      copyPath: () => copy(paths.join("\n")),
    }
    const groups = menuGroups(target, {
      local: machine.isSelf,
      favorite: favoriteState,
      canCreate,
      atVirtualRoot: tab.path === "",
    })
    return { groups, run: (id) => run[id]() }
  }

  // 右键没选中的项先选中它；右键已在多选里的项，对整组操作。
  const listMenu = (path: string | undefined): PickerMenu => {
    const entry = visible.find((item) => item.path === path)
    if (!entry) return menuFor({ type: "blank", path: tab.path })
    if (selectedEntries.length > 1 && tab.selected.includes(entry.path)) {
      return menuFor({ type: "entries", entries: selectedEntries })
    }
    select(entry, null)
    return menuFor({ type: "entries", entries: [entry] })
  }

  const placeMenu = (placeId: string | undefined): PickerMenu | null => {
    const place = places.find((item) => item.id === placeId)
    return place ? menuFor({ type: "place", path: place.path, favorite: Boolean(place.favorite) }) : null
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
    canFavorite,
    isFavorite: Boolean(favoritePlace?.favorite),
    toggleFavorite,
    removeFavorite,
    listMenu,
    placeMenu,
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
