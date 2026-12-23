// 文件标签页左边的面板（表头最左边的按钮打开）。顶上一排按钮从左到右：速览（同一目录与最近的文件，点了在这个
// 标签里换成它）、搜索这个文件、关闭。2026-12-01 用户定的参照图里后面还有「工作区的改动」「分支」两个，这一版不做。
// 标签页区窄的时候面板叠在文件上面（不挤正文）。

import * as React from "react"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CaseSensitiveIcon,
  FilesIcon,
  RegexIcon,
  SearchIcon,
  XIcon,
} from "lucide-react"

import { cn } from "@vantaloom/ui/lib/utils"
import { Hint } from "@vantaloom/plugin-sdk/shared/hint"
import { useContributions } from "@vantaloom/workbench-kernel"
import { FileTypeIcon, type WorkspaceRoot } from "../modules/workspace-files/api"

import { FILE_QUICK_LISTS, type FileQuickListArgs, type FileQuickListEntry } from "../modules/file-viewer/extension-points"
import type { FilePanelMode } from "./panel-store"
import { TabHeader, TabHeaderButton, TabHeaderSpacer } from "@vantaloom/plugin-sdk/shared/tab-header"

import { baseName, dirName } from "./parts"
import type { SearchOptions, SearchResult } from "./search"
import { useT, useTranslateLabel } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS } from "./i18n"

export const SIDE_PANEL_WIDTH = 240

export interface FileSearchState {
  query: string
  setQuery: (query: string) => void
  options: SearchOptions
  setOptions: (options: SearchOptions) => void
  result: SearchResult
  current: number
  pick: (index: number) => void
  step: (direction: 1 | -1) => void
}

/* -------------------------------------------------------------------------- */
/* 速览                                                                          */
/* -------------------------------------------------------------------------- */

function QuickList({
  entry,
  args,
  onOpen,
}: {
  entry: FileQuickListEntry
  args: FileQuickListArgs
  onOpen: (path: string) => void
}) {
  const _t = useT(NS)
  const translateLabel = useTranslateLabel()
  const files = entry.useFiles(args)
  // 同名的（不同目录下的 index.ts）带上上一级目录，免得分不清；不放灰色的整条路径。
  const names = React.useMemo(() => {
    const counts = new Map<string, number>()
    for (const path of files) counts.set(baseName(path), (counts.get(baseName(path)) ?? 0) + 1)
    return files.map((path) => {
      const name = baseName(path)
      const parent = baseName(dirName(path))
      return (counts.get(name) ?? 0) > 1 && parent ? `${parent}/${name}` : name
    })
  }, [files])
  return (
    <section className="pb-1">
      <h3 className="flex h-7 items-center px-3 text-caption font-medium text-muted-foreground">{translateLabel(entry.label)}</h3>
      {files.length === 0 ? (
        <p className="flex h-7 items-center px-3 text-label text-muted-foreground/70">{_t("sidebar.none")}</p>
      ) : (
        files.map((path, index) => {
          const current = path === args.path
          return (
            <Hint key={path} label={path} side="right">
              <button
                type="button"
                aria-current={current ? "true" : undefined}
                onClick={() => onOpen(path)}
                className={cn(
                  "mx-1.5 flex h-7 w-[calc(100%-12px)] min-w-0 items-center gap-2 rounded-md px-1.5 text-left text-body outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                  current ? "bg-muted font-medium text-foreground" : "text-foreground/90 hover:bg-muted/60"
                )}
              >
                <FileTypeIcon name={baseName(path)} className="size-4 shrink-0" />
                <span className="min-w-0 truncate">{names[index]}</span>
              </button>
            </Hint>
          )
        })
      )}
    </section>
  )
}

function QuickView({ args, onOpen }: { args: FileQuickListArgs; onOpen: (path: string) => void }) {
  const lists = useContributions<FileQuickListEntry>(FILE_QUICK_LISTS)
  return (
    <div className="py-1">
      {lists.map((entry) => (
        <QuickList key={entry.id} entry={entry} args={args} onOpen={onOpen} />
      ))}
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* 搜索                                                                          */
/* -------------------------------------------------------------------------- */

function OptionToggle({
  label,
  pressed,
  onClick,
  children,
}: {
  label: string
  pressed: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <Hint label={label} side="bottom">
      <button
        type="button"
        aria-label={label}
        aria-pressed={pressed}
        onClick={onClick}
        className="grid size-6 shrink-0 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 aria-pressed:bg-info/15 aria-pressed:text-info-ink [&_svg]:size-4"
      >
        {children}
      </button>
    </Hint>
  )
}

function SearchView({ search }: { search: FileSearchState }) {
  const _t = useT(NS)
  const { query, setQuery, options, setOptions, result, current, pick, step } = search
  const inputRef = React.useRef<HTMLInputElement>(null)
  const listRef = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])
  // 当前那条滚进结果列表的可见区（只滚列表自己）。
  React.useEffect(() => {
    const list = listRef.current
    const row = list?.querySelector<HTMLElement>(`[data-match="${current}"]`)
    if (!list || !row) return
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight
  }, [current])
  const count = result.matches.length
  const status = result.error
    ? result.error
    : !query
      ? ""
      : count === 0
        ? _t("sidebar.noMatches")
        : `${count > 0 ? current + 1 : 0} / ${count}${result.truncated ? "+" : ""}`
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-2 pt-2">
        <label className="flex h-8 min-w-0 items-center gap-1.5 rounded-lg border border-border bg-background pr-1 pl-2.5 focus-within:border-ring/60">
          <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault()
                step(event.shiftKey ? -1 : 1)
              } else if (event.key === "Escape" && query) {
                event.stopPropagation()
                setQuery("")
              }
            }}
            placeholder={_t("sidebar.searchPlaceholder")}
            aria-label={_t("sidebar.searchPlaceholder")}
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent text-body text-foreground outline-none placeholder:text-muted-foreground/70"
          />
          <OptionToggle
            label={_t("sidebar.matchCase")}
            pressed={options.caseSensitive}
            onClick={() => setOptions({ ...options, caseSensitive: !options.caseSensitive })}
          >
            <CaseSensitiveIcon />
          </OptionToggle>
          <OptionToggle label={_t("sidebar.regex")} pressed={options.regex} onClick={() => setOptions({ ...options, regex: !options.regex })}>
            <RegexIcon />
          </OptionToggle>
        </label>
        <div className="flex h-8 items-center gap-0.5 pl-1">
          <span className={cn("min-w-0 flex-1 truncate text-label tabular-nums", result.error ? "text-destructive" : "text-muted-foreground")}>
            {status}
          </span>
          <TabHeaderButton label={_t("sidebar.prevMatch")} disabled={count === 0} onClick={() => step(-1)}>
            <ArrowUpIcon />
          </TabHeaderButton>
          <TabHeaderButton label={_t("sidebar.nextMatch")} disabled={count === 0} onClick={() => step(1)}>
            <ArrowDownIcon />
          </TabHeaderButton>
        </div>
      </div>
      <div ref={listRef} className="relative min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {result.matches.map((match, index) => (
          <button
            key={index}
            type="button"
            data-match={index}
            onClick={() => pick(index)}
            className={cn(
              "flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-left font-mono text-label outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
              index === current ? "bg-muted text-foreground" : "text-foreground/85 hover:bg-muted/60"
            )}
          >
            {match.line !== undefined ? (
              <span className="w-8 shrink-0 text-right text-muted-foreground tabular-nums">{match.line}</span>
            ) : null}
            <span className="min-w-0 flex-1 truncate whitespace-pre">
              {match.before}
              <span className="rounded-sm bg-warning/35 text-foreground">{match.text}</span>
              {match.after}
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* 面板                                                                          */
/* -------------------------------------------------------------------------- */

export function FileSidePanel({
  mode,
  setMode,
  root,
  path,
  conversationId,
  onOpen,
  search,
  overlay,
}: {
  mode: FilePanelMode
  setMode: (mode: FilePanelMode | null) => void
  root: WorkspaceRoot
  path: string
  conversationId: string
  onOpen: (path: string) => void
  search: FileSearchState
  /** 标签页区窄：叠在文件上面。 */
  overlay: boolean
}) {
  const _t = useT(NS)
  const args = React.useMemo<FileQuickListArgs>(() => ({ root, path, conversationId }), [root, path, conversationId])
  return (
    <aside
      aria-label={_t("sidebar.title")}
      className={cn(
        "flex shrink-0 flex-col border-r border-border bg-background",
        overlay && "absolute inset-y-0 left-0 z-20 shadow-float"
      )}
      style={{ width: SIDE_PANEL_WIDTH }}
    >
      <TabHeader>
        <TabHeaderButton label={_t("sidebar.browseTab")} pressed={mode === "quick"} onClick={() => setMode("quick")}>
          <FilesIcon />
        </TabHeaderButton>
        <TabHeaderButton label={_t("sidebar.searchTab")} pressed={mode === "search"} onClick={() => setMode("search")}>
          <SearchIcon />
        </TabHeaderButton>
        <TabHeaderSpacer />
        <TabHeaderButton label={_t("sidebar.close")} onClick={() => setMode(null)}>
          <XIcon />
        </TabHeaderButton>
      </TabHeader>
      {mode === "quick" ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <QuickView args={args} onOpen={onOpen} />
        </div>
      ) : (
        <SearchView search={search} />
      )}
    </aside>
  )
}
