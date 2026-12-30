// 「改动」标签页（标签类型 "changes"）：旧版变更浏览器（apps/vantaloom/features/agent/changes-browser.tsx）搬来
// （2026-12-01 用户：「diff 就把之前 vantaloom 的那个抄过来」）。顶栏选来源、主区按文件列出改动且逐个可展开成
// 逐行差异、右侧一条可收起的文件清单；上一处 / 下一处改动跨文件跳、行内 / 并排、长行换行、忽略空白都照旧。
//
// 和旧版不同的地方：
//   · 来源不再写死，是贡献列表 FILE_CHANGE_SOURCES（和右侧「文件」卡片同一份：未提交 / 相对主分支 / 上一轮 /
//     整个会话，插件还能加）；每个来源自己给文件清单（useChanges）和逐行差异（useFileDiff）；
//   · 旧版终端来源才有的写操作（暂存 / 提交 / 推送 / 丢弃 / 分支 / PR）与行批注这一版没搬：对话这边没有这些；
//   · 「打开文件」开的是工作台的文件标签。

import * as React from "react"
import { flushSync } from "react-dom"
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  Columns2Icon,
  CopyIcon,
  ExternalLinkIcon,
  FileTextIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  SpaceIcon,
  WrapTextIcon,
} from "lucide-react"

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@vantaloom/ui/components/context-menu"
import { DiffStat } from "@vantaloom/ui/components/diff-stat"
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@vantaloom/ui/components/dropdown-menu"
import { toast } from "@vantaloom/ui/components/sonner"
import { copyTextToClipboard } from "@vantaloom/ui/lib/clipboard"
import { cn } from "@vantaloom/ui/lib/utils"
import { type TabRenderProps, useContributions, useWorkbench } from "@vantaloom/workbench-kernel"
import {
  type FileChange,
  type FileDiff,
  FileTypeIcon,
  useWorkspaceFilesValue,
  type WorkspaceRoot,
} from "../modules/workspace-files/api"
import {
  FILE_CHANGE_SOURCES,
  type FileChangeSourceArgs,
  type FileChangeSourceEntry,
  type FileDiffArgs,
} from "../modules/workspace-files/extension-points"
import { Menu, MENU_CONTENT_CLASS } from "@vantaloom/plugin-sdk/shared/menu"
import { EmptyState } from "@vantaloom/plugin-sdk/shared/empty-state"
import { Hint } from "@vantaloom/plugin-sdk/shared/hint"
import { CodeDiffSkeleton, PanelLoadingState } from "@vantaloom/plugin-sdk/shared/loading-state"

import { DiffTabViewer } from "./diff/diff-viewer"
import { parseUnifiedDiff, useElementSize } from "./diff/diff-model"
import type { DiffTabViewerNav, DiffTabViewerView } from "./diff/diff-types"
import { FILE_VIEWER_EVENTS } from "../modules/file-viewer/extension-points"
import { TabHeader, TabHeaderButton, TabHeaderSpacer, TabHeaderTitle } from "@vantaloom/plugin-sdk/shared/tab-header"


import { baseName, toRootRelative } from "./parts"
import { useT, useTranslateLabel } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS } from "./i18n"
import { useUiState } from "@vantaloom/plugin-sdk/plugins/settings/api"
import {
  CHANGES_DIFF_VIEW_KEY,
  CHANGES_IGNORE_WHITESPACE_KEY,
  CHANGES_WRAP_KEY,
  decodeDiffView,
  decodeFlag,
  TAB_CHANGES_UI_STATE,
} from "./ui-state"

const STATUS_LETTER: Record<string, string> = {
  added: "A",
  deleted: "D",
  renamed: "R",
  modified: "M",
}

const DIFF_ROW_HEIGHT = 22
const DIFF_MAX_HEIGHT = 352
/** 标签页区比这窄就只行内，清单和差异轮流占满宽度。 */
const NARROW_WIDTH = 560

// diff 框跟着内容高：几行的小改动不留一大块空白，超过上限再在框里滚。
// 行数不到上限时 DiffTabViewer 也不会折叠（要连着 18 行没变才折），所以按解析出的行数算是准的。
// 一行文本改动都没有（只改了权限、纯改名、二进制）时返回 null，由调用方显示空态。
// 并排时一段连续增删按较长一侧占行，行数比行内少。
function diffHeight(diff: string, view: DiffTabViewerView) {
  const lines = parseUnifiedDiff(diff)
  if (lines.length === 0) return null
  let rows = 0
  let deleted = 0
  let inserted = 0
  for (const line of [...lines, null]) {
    if (view === "split" && line && line.type !== "context") {
      if (line.type === "delete") deleted += 1
      else inserted += 1
      continue
    }
    rows += Math.max(deleted, inserted) + (line ? 1 : 0)
    deleted = 0
    inserted = 0
  }
  if (view === "unified") rows = lines.length
  return Math.min(rows * DIFF_ROW_HEIGHT + 14, DIFF_MAX_HEIGHT)
}

/* -------------------------------------------------------------------------- */
/* 标签                                                                          */
/* -------------------------------------------------------------------------- */

interface FocusRequest {
  path: string
  nonce: number
}

export function ChangesTabView({ tab, groupId }: TabRenderProps) {
  const _t = useT(NS)
  const roots = useWorkspaceFilesValue(React.useCallback((service) => service.roots(groupId), [groupId]))
  const root = roots[0]
  const sources = useContributions<FileChangeSourceEntry>(FILE_CHANGE_SOURCES)
  const focus = tab.params?.focus as FocusRequest | undefined
  // 对话里来的默认看「上一轮」（旧版的「本轮」）。
  const preferred = sources.find((entry) => entry.id === "lastRound")?.id ?? sources[0]?.id ?? ""
  const [scope, setScope] = React.useState(preferred)
  const source = sources.find((entry) => entry.id === scope) ?? sources[0]

  // 对话里点了某个文件的改动：先在「上一轮」里找，没有就按来源的顺序往下找（整个会话、未提交…）。
  const tried = React.useRef(new Set<string>())
  React.useEffect(() => {
    if (!focus) return
    tried.current = new Set()
    setScope(preferred)
    // 只在新的请求（nonce）来时重来。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.nonce])
  const onFocusMissing = React.useCallback(() => {
    if (source) tried.current.add(source.id)
    const next = sources.find((entry) => !tried.current.has(entry.id))
    if (next) setScope(next.id)
  }, [source, sources])

  const [sidebarOpen, writeSidebar] = useUiState(TAB_CHANGES_UI_STATE, "sidebar", raw => raw !== false)
  const setSidebarOpen = (next: React.SetStateAction<boolean>) => writeSidebar(prev => typeof next === "function" ? next(prev) : next)
  // 行内 / 并排、忽略空白、换行：后端界面状态 builtin.tab-changes（L73）。
  const [diffView, setDiffView] = useUiState(TAB_CHANGES_UI_STATE, CHANGES_DIFF_VIEW_KEY, decodeDiffView)
  const [ignoreWhitespace, setIgnoreWhitespace] = useUiState(TAB_CHANGES_UI_STATE, CHANGES_IGNORE_WHITESPACE_KEY, decodeFlag)
  const [wrap, setWrap] = useUiState(TAB_CHANGES_UI_STATE, CHANGES_WRAP_KEY, decodeFlag)
  const [sizeRef, size] = useElementSize<HTMLDivElement>()
  const narrow = size.width > 0 && size.width < NARROW_WIDTH

  return (
    <div ref={sizeRef} className="flex min-h-0 min-w-0 flex-1 flex-col">
      {!root || !source ? (
        <>
          <TabHeader>
            <TabHeaderTitle>{_t("changes.title")}</TabHeaderTitle>
          </TabHeader>
          <div className="px-3 py-4 text-body text-muted-foreground">{_t("changes.noSource")}</div>
        </>
      ) : (
        <ChangesBrowser
          key={source.id}
          groupId={groupId}
          root={root}
          source={source}
          sources={sources}
          onScopeChange={setScope}
          focus={focus}
          onFocusMissing={onFocusMissing}
          narrow={narrow}
          sidebarOpen={sidebarOpen}
          setSidebarOpen={setSidebarOpen}
          diffView={diffView}
          setDiffView={(next) => setDiffView(() => next)}
          ignoreWhitespace={ignoreWhitespace}
          toggleIgnoreWhitespace={() => setIgnoreWhitespace((prev) => !prev)}
          wrap={wrap}
          toggleWrap={() => setWrap((prev) => !prev)}
        />
      )}
    </div>
  )
}

/** 菜单里一个来源的文件数（一个来源一个组件，来源的钩子顺序不会乱）。 */
function SourceCount({ source, args }: { source: FileChangeSourceEntry; args: FileChangeSourceArgs }) {
  return <>{source.useChanges(args).length}</>
}

const useNoDiff = (_args: FileDiffArgs): FileDiff | undefined => undefined
const useNotDiffLoading = (_args: FileDiffArgs): boolean => false
const useNotChangesLoading = (_args: FileChangeSourceArgs): boolean => false

/** 一个展开的文件的逐行差异（来源的 useFileDiff 是钩子：一个文件一个组件）。 */
function RowDiff({
  source,
  args,
  path,
  ignoreWhitespace,
  view,
  wrap,
  navActive,
  navRef,
  onDiff,
  wrapHeight,
  onContentHeight,
}: {
  source: FileChangeSourceEntry
  args: FileChangeSourceArgs
  path: string
  ignoreWhitespace: boolean
  view: DiffTabViewerView
  wrap: boolean
  navActive: boolean
  navRef: (nav: DiffTabViewerNav | null) => void
  onDiff: (path: string, diff: FileDiff | null) => void
  wrapHeight: number | undefined
  onContentHeight: (height: number) => void
}) {
  const _t = useT(NS)
  const useFileDiff = source.useFileDiff ?? useNoDiff
  const useIsDiffLoading = source.useIsDiffLoading ?? useNotDiffLoading
  const diff = useFileDiff({ ...args, path, ignoreWhitespace })
  const diffLoading = useIsDiffLoading({ ...args, path, ignoreWhitespace })
  React.useEffect(() => onDiff(path, diff ?? null), [diff, onDiff, path])
  if (!source.useFileDiff) {
    return <div className="px-6 py-3 text-body text-muted-foreground">{_t("changes.listOnly")}</div>
  }
  if (!diff && diffLoading) {
    return <CodeDiffSkeleton label={_t("loading.diff")} detail={path} compact lines={4} />
  }
  if (diff?.binary) {
    return <div className="px-6 py-3 text-body text-muted-foreground">{_t("changes.binaryNoDiff")}</div>
  }
  const height = diff ? diffHeight(diff.diff, view) : null
  if (!diff || height === null) {
    return (
      <div className="px-6 py-3 text-body text-muted-foreground">
        {ignoreWhitespace ? _t("changes.noChangeIgnoreWs") : _t("changes.noTextDiffInSection")}
      </div>
    )
  }
  return (
    <DiffTabViewer
      file={{ name: baseName(path), path }}
      diff={diff.diff}
      view={view}
      wrap={wrap}
      navActive={navActive}
      navRef={navRef}
      onContentHeight={onContentHeight}
      className="w-full rounded-lg border border-border"
      style={{ height: wrap && wrapHeight !== undefined ? Math.min(wrapHeight + 14, DIFF_MAX_HEIGHT) : height }}
    />
  )
}

function ChangesBrowser({
  groupId,
  root,
  source,
  sources,
  onScopeChange,
  focus,
  onFocusMissing,
  narrow,
  sidebarOpen,
  setSidebarOpen,
  diffView,
  setDiffView,
  ignoreWhitespace,
  toggleIgnoreWhitespace,
  wrap,
  toggleWrap,
}: {
  groupId: string
  root: WorkspaceRoot
  source: FileChangeSourceEntry
  sources: readonly FileChangeSourceEntry[]
  onScopeChange: (id: string) => void
  focus: FocusRequest | undefined
  onFocusMissing: () => void
  narrow: boolean
  sidebarOpen: boolean
  setSidebarOpen: (open: boolean | ((open: boolean) => boolean)) => void
  diffView: DiffTabViewerView
  setDiffView: (view: DiffTabViewerView) => void
  ignoreWhitespace: boolean
  toggleIgnoreWhitespace: () => void
  wrap: boolean
  toggleWrap: () => void
}) {
  const _t = useT(NS)
  const tl = useTranslateLabel()
  const ctx = useWorkbench()
  const args = React.useMemo<FileChangeSourceArgs>(() => ({ conversationId: groupId, root }), [groupId, root])
  const rows = source.useChanges(args)
  const useIsChangesLoading = source.useIsChangesLoading ?? useNotChangesLoading
  const changesLoading = useIsChangesLoading(args)
  const totals = React.useMemo(
    () =>
      rows.reduce(
        (sum, row) => ({ additions: sum.additions + (row.additions ?? 0), deletions: sum.deletions + (row.deletions ?? 0) }),
        { additions: 0, deletions: 0 }
      ),
    [rows]
  )
  const [expanded, setExpanded] = React.useState<Set<string>>(new Set())
  /** 展开过的文件读回来的差异（null = 这个来源里没有它的文字改动）：跳改动时跳过二进制 / 没有文字改动的。 */
  const [diffs, setDiffs] = React.useState<Record<string, FileDiff | null>>({})
  const onDiff = React.useCallback(
    (path: string, diff: FileDiff | null) => setDiffs((current) => (current[path] === diff ? current : { ...current, [path]: diff })),
    []
  )
  const [wrapHeights, setWrapHeights] = React.useState<Record<string, number>>({})
  const effectiveView: DiffTabViewerView = narrow ? "unified" : diffView
  const rowRefs = React.useRef(new Map<string, HTMLDivElement | null>())
  // 照 Orca diff 标签页的上一处 / 下一处改动：在各文件的改动块之间跳，跨文件时自动展开。
  const navRefs = React.useRef(new Map<string, DiffTabViewerNav>())
  const [navPath, setNavPath] = React.useState<string | null>(null)
  const [navPending, setNavPending] = React.useState<{ path: string; from: "start" | "end" } | null>(null)
  const listRef = React.useRef<HTMLDivElement>(null)
  const isBinary = (path: string) => diffs[path]?.binary === true

  function openFile(path: string) {
    ctx.tabs.open(groupId, "file", { key: path, params: { path } })
  }

  function toggleRow(path: string) {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  // 照 Orca 的 Collapse All：有没展开的就全部展开，否则全部收起。
  const allExpanded = rows.length > 0 && rows.every((row) => expanded.has(row.path))
  function toggleAll() {
    setExpanded(allExpanded ? new Set() : new Set(rows.map((row) => row.path)))
  }

  function revealRow(path: string) {
    // 窄的时候清单盖着 diff：先同步收起清单，下面的测量和滚动才落在可见的 diff 列上。
    if (narrow) flushSync(() => setSidebarOpen(false))
    setNavPath(path)
    if (!expanded.has(path)) toggleRow(path)
    // 只滚清单自己的列表容器：`scrollIntoView` 会连带滚动所有可滚动祖先（标签页区 / 页面列），把外面的布局一起拽走。
    const row = rowRefs.current.get(path)
    const list = listRef.current
    if (!row || !list) return
    const delta = row.getBoundingClientRect().top - list.getBoundingClientRect().top
    list.scrollTo({ top: list.scrollTop + delta, behavior: "smooth" })
  }

  // 对话里点了这个文件的改动：展开、滚到它；这个来源里没有就让外面换下一个来源找。
  const handledFocus = React.useRef<number | null>(null)
  React.useEffect(() => {
    if (!focus || handledFocus.current === focus.nonce) return
    handledFocus.current = focus.nonce
    const path = toRootRelative(focus.path, root)
    if (rows.some((row) => row.path === path)) {
      window.requestAnimationFrame(() => revealRow(path))
    } else {
      onFocusMissing()
    }
    // revealRow 每次渲染都是新函数；只认新的请求。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.nonce, rows])

  const navRows = rows.filter((row) => !isBinary(row.path))

  function revealChange(path: string, offset: number) {
    const row = rowRefs.current.get(path)
    const list = listRef.current
    if (!row || !list) return
    // 文件头 h-8 下面紧跟 diff 框；那块已经在清单可见范围里就不动。
    const y = row.getBoundingClientRect().top - list.getBoundingClientRect().top + 32 + offset
    if (y >= 0 && y <= list.clientHeight - 48) return
    list.scrollTo({ top: list.scrollTop + y - list.clientHeight / 3, behavior: "smooth" })
  }

  function enterFile(path: string, from: "start" | "end") {
    setNavPath(path)
    if (!expanded.has(path)) toggleRow(path)
    setNavPending({ path, from })
  }

  function nextTextRow(from: number, direction: 1 | -1) {
    let next = from
    while (rows[next] && isBinary(rows[next]!.path)) next += direction
    return rows[next]
  }

  function stepChange(direction: 1 | -1) {
    if (narrow && sidebarOpen) flushSync(() => setSidebarOpen(false))
    // 按整张清单定位：当前文件可能是二进制、也可能已被收起，都从它的邻居接着找。
    const index = navPath ? rows.findIndex((row) => row.path === navPath) : -1
    if (navPath && index !== -1 && expanded.has(navPath) && !isBinary(navPath)) {
      const offset = navRefs.current.get(navPath)?.step(direction)
      if (offset !== undefined && offset !== null) {
        revealChange(navPath, offset)
        return
      }
    }
    const row = nextTextRow(index === -1 ? (direction === 1 ? 0 : rows.length - 1) : index + direction, direction)
    if (row) enterFile(row.path, direction === 1 ? "start" : "end")
  }

  // 跨到的文件刚展开：等它的 diff 读回、viewer 挂上并排好版再跳到第一 / 最后一块。
  const navPendingRef = React.useRef(navPending)
  navPendingRef.current = navPending
  function runPendingNav(path: string) {
    window.requestAnimationFrame(() => {
      const pending = navPendingRef.current
      const nav = navRefs.current.get(path)
      if (!pending || pending.path !== path || !nav) return
      setNavPending(null)
      const offset = nav.step(pending.from === "start" ? 1 : -1, pending.from)
      if (offset !== null) revealChange(path, offset)
    })
  }
  React.useEffect(() => {
    if (!navPending) return
    const { path, from } = navPending
    if (navRefs.current.has(path)) {
      runPendingNav(path)
      return
    }
    const diff = diffs[path]
    // 读回来却没有文本改动（纯改名、只改权限、二进制）：跳过它接着找。
    if (diff !== undefined && (diff === null || diff.binary || diffHeight(diff.diff, effectiveView) === null)) {
      setNavPending(null)
      const direction = from === "start" ? 1 : -1
      const index = rows.findIndex((row) => row.path === path)
      const row = nextTextRow(index + direction, direction)
      if (row) enterFile(row.path, from)
    }
    // 只在待跳目标或读回的 diff 变化时再看一次；enterFile 等每次渲染都是新函数。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navPending, diffs, rows, effectiveView])

  return (
    <div className="flex size-full min-h-0 flex-col">
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <TabHeader>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="vtl-press flex h-7 min-w-0 items-center gap-1 rounded-md px-1.5 text-body font-medium text-foreground outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 aria-expanded:bg-muted"
            >
              <span className="truncate">{tl(source.label)}</span>
              <ChevronDownIcon className="size-3.5 text-muted-foreground" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className={MENU_CONTENT_CLASS}>
            {sources.map((entry) => (
              <Menu.ChoiceItem
                key={entry.id}
                icon={entry.icon}
                label={tl(entry.label)}
                title={entry.description ? tl(entry.description) : undefined}
                value={<SourceCount source={entry} args={args} />}
                selected={entry.id === source.id}
                closeOnSelect
                onSelect={() => onScopeChange(entry.id)}
              />
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        <DiffStat additions={totals.additions} deletions={totals.deletions} />

        <TabHeaderSpacer />
        <div className="flex shrink-0 items-center gap-1">
          <TabHeaderButton label={allExpanded ? _t("changes.collapseAll") : _t("changes.expandAll")} disabled={rows.length === 0} onClick={toggleAll}>
            {allExpanded ? <ChevronsDownUpIcon /> : <ChevronsUpDownIcon />}
          </TabHeaderButton>
          <TabHeaderButton label={_t("changes.prevChange")} disabled={navRows.length === 0} onClick={() => stepChange(-1)}>
            <ChevronUpIcon />
          </TabHeaderButton>
          <TabHeaderButton label={_t("changes.nextChange")} disabled={navRows.length === 0} onClick={() => stepChange(1)}>
            <ChevronDownIcon />
          </TabHeaderButton>
          {narrow ? null : (
            <TabHeaderButton
              label={diffView === "split" ? _t("changes.splitHint") : _t("changes.unifiedHint")}
              pressed={diffView === "split"}
              onClick={() => setDiffView(diffView === "split" ? "unified" : "split")}
            >
              <Columns2Icon />
            </TabHeaderButton>
          )}
          <TabHeaderButton
            label={wrap ? _t("changes.wrapOnHint") : _t("changes.wrapOffHint")}
            pressed={wrap}
            onClick={toggleWrap}
          >
            <WrapTextIcon />
          </TabHeaderButton>
          <TabHeaderButton
            label={ignoreWhitespace ? _t("changes.ignoreWsOnHint") : _t("changes.ignoreWsOffHint")}
            pressed={ignoreWhitespace}
            onClick={toggleIgnoreWhitespace}
          >
            <SpaceIcon />
          </TabHeaderButton>
          <TabHeaderButton
            label={sidebarOpen ? _t("changes.hideFileList") : _t("changes.showFileList")}
            onClick={() => setSidebarOpen((open) => !open)}
          >
            {sidebarOpen ? <PanelRightCloseIcon /> : <PanelRightOpenIcon />}
          </TabHeaderButton>
        </div>
          </TabHeader>
        </ContextMenuTrigger>
        <ContextMenuContent menuTarget={{ kind: "files.changes", id: root.id, scope: groupId }} className="min-w-44">
          <ContextMenuItem disabled={rows.length === 0} onSelect={toggleAll}>
            {allExpanded ? <ChevronsDownUpIcon /> : <ChevronsUpDownIcon />}
            {allExpanded ? _t("changes.collapseAll") : _t("changes.expandAll")}
          </ContextMenuItem>
          {narrow ? null : (
            <ContextMenuItem onSelect={() => setDiffView(diffView === "split" ? "unified" : "split")}>
              <Columns2Icon />
              {diffView === "split" ? _t("changes.unified") : _t("changes.split")}
            </ContextMenuItem>
          )}
          <ContextMenuItem onSelect={toggleWrap}>
            <WrapTextIcon />
            {wrap ? _t("changes.disableWrap") : _t("changes.enableWrap")}
          </ContextMenuItem>
          <ContextMenuItem onSelect={toggleIgnoreWhitespace}>
            <SpaceIcon />
            {ignoreWhitespace ? _t("changes.showWs") : _t("changes.ignoreWs")}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={() => setSidebarOpen((open) => !open)}>
            {sidebarOpen ? <PanelRightCloseIcon /> : <PanelRightOpenIcon />}
            {sidebarOpen ? _t("changes.hideFileList") : _t("changes.showFileList")}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>

      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <div
          ref={listRef}
          className={cn(
            "min-h-0 min-w-0 flex-1 overflow-y-auto px-1.5 pb-3",
            // 窄的时候清单打开时占满整栏，diff 不再挤成半栏。
            narrow && sidebarOpen && "hidden"
          )}
        >
          {rows.length === 0 ? (
            changesLoading ? (
              <PanelLoadingState label={_t("loading.changes")} showBar />
            ) : (
              <EmptyState description={_t("changes.emptySection")} className="h-full" />
            )
          ) : (
            rows.map((row: FileChange) => {
              const isOpen = expanded.has(row.path)
              const name = baseName(row.path)
              return (
                <div
                  key={row.path}
                  ref={(element) => {
                    rowRefs.current.set(row.path, element)
                  }}
                  className="border-b border-border/50 last:border-b-0"
                >
                  <ContextMenu>
                    <ContextMenuTrigger asChild>
                      <div className="group flex items-center rounded-md transition-colors hover:bg-muted/60">
                        <Hint label={row.path} side="top">
                          <button
                            type="button"
                            onClick={() => {
                              toggleRow(row.path)
                              if (!isOpen) setNavPath(row.path)
                            }}
                            className="flex h-8 min-w-0 flex-1 items-center gap-1.5 px-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                          >
                            <ChevronRightIcon className="vtl-disclosure size-3.5 shrink-0 text-muted-foreground" data-open={isOpen} />
                            <FileTypeIcon name={name} className="size-4 shrink-0" />
                            <span className={cn("min-w-0 flex-1 truncate text-label", row.status === "deleted" && "line-through")}>
                              <span className="text-muted-foreground">{row.path.slice(0, row.path.length - name.length)}</span>
                              <span className="text-foreground">{name}</span>
                            </span>
                            {isBinary(row.path) ? (
                              <span className="shrink-0 text-caption text-muted-foreground">{_t("changes.binary")}</span>
                            ) : (
                              <DiffStat additions={row.additions} deletions={row.deletions} />
                            )}
                            {row.status === "added" ? (
                              <span className="shrink-0 rounded-full bg-[var(--vtl-diff-insert-fg)]/15 px-1.5 text-caption text-[var(--vtl-diff-insert-fg)]">
                                {_t("changes.addedBadge")}</span>
                            ) : null}
                          </button>
                        </Hint>
                        {row.status !== "deleted" ? (
                          <TabHeaderButton
                            label={_t("changes.openFilePath", { path: row.path })}
                            onClick={() => openFile(row.path)}
                            className="mr-0.5"
                          >
                            <FileTextIcon />
                          </TabHeaderButton>
                        ) : null}
                      </div>
                    </ContextMenuTrigger>
                    <ContextMenuContent menuTarget={{ kind: "files.change", id: row.path, scope: root.id }} className="min-w-44">
                      <ContextMenuItem
                        onSelect={() =>
                          ctx.emit(FILE_VIEWER_EVENTS.openDiffTab, groupId, {
                            path: row.path,
                            rootId: root.id,
                            scope: source.id === "branch" ? "branch" : "uncommitted",
                            additions: row.additions,
                            deletions: row.deletions,
                          })
                        }
                      >
                        <ExternalLinkIcon />
                        {_t("diffTab.openInNewTab")}
                      </ContextMenuItem>
                      {row.status !== "deleted" ? (
                        <ContextMenuItem onSelect={() => openFile(row.path)}>
                          <FileTextIcon />
                          {_t("changes.openFile")}</ContextMenuItem>
                      ) : null}
                      <ContextMenuItem
                        onSelect={() => {
                          void copyTextToClipboard(row.path).then((ok) => {
                            if (ok) toast.success(_t("changes.copiedPath"))
                            else toast.error(_t("changes.copyFailed"))
                          })
                        }}
                      >
                        <CopyIcon />
                        {_t("changes.copyPath")}</ContextMenuItem>
                    </ContextMenuContent>
                  </ContextMenu>
                  {isOpen ? (
                    <div className="pb-2">
                      <RowDiff
                        source={source}
                        args={args}
                        path={row.path}
                        ignoreWhitespace={ignoreWhitespace}
                        view={effectiveView}
                        wrap={wrap}
                        navActive={navPath === row.path}
                        onDiff={onDiff}
                        navRef={(nav) => {
                          if (!nav) {
                            navRefs.current.delete(row.path)
                            return
                          }
                          const fresh = !navRefs.current.has(row.path)
                          navRefs.current.set(row.path, nav)
                          if (fresh && navPendingRef.current?.path === row.path) runPendingNav(row.path)
                        }}
                        wrapHeight={wrapHeights[row.path]}
                        onContentHeight={(content) =>
                          setWrapHeights((current) =>
                            current[row.path] === content ? current : { ...current, [row.path]: content }
                          )
                        }
                      />
                    </div>
                  ) : null}
                </div>
              )
            })
          )}
        </div>

        {sidebarOpen ? (
          <aside
            className={cn(
              "flex h-full shrink-0 flex-col overflow-y-auto p-1.5",
              narrow ? "w-full" : "w-56 max-w-[60%] border-l border-border"
            )}
          >
            {rows.map((row) => (
              <ContextMenu key={row.path}>
                <Hint label={row.path} side="left">
                  <ContextMenuTrigger asChild>
                    <button
                      type="button"
                      onClick={() => revealRow(row.path)}
                      className={cn(
                        "flex h-7 w-full shrink-0 items-center gap-2 rounded-md px-2 text-left text-body outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40",
                        navPath === row.path && "bg-muted"
                      )}
                    >
                      <FileTypeIcon name={baseName(row.path)} className="size-4 shrink-0" />
                      <span className={cn("min-w-0 flex-1 truncate", row.status === "deleted" && "text-muted-foreground line-through")}>
                        {baseName(row.path)}
                      </span>
                      <span className="shrink-0 text-caption text-muted-foreground">{STATUS_LETTER[row.status] ?? "M"}</span>
                    </button>
                  </ContextMenuTrigger>
                </Hint>
                <ContextMenuContent menuTarget={{ kind: "files.change-nav", id: row.path, scope: root.id }} className="min-w-44">
                  {row.status !== "deleted" ? (
                    <ContextMenuItem onSelect={() => openFile(row.path)}>
                      <FileTextIcon />
                      {_t("changes.openFile")}</ContextMenuItem>
                  ) : null}
                  <ContextMenuItem
                    onSelect={() => {
                      void copyTextToClipboard(row.path).then((ok) => {
                        if (ok) toast.success(_t("changes.copiedPath"))
                        else toast.error(_t("changes.copyFailed"))
                      })
                    }}
                  >
                    <CopyIcon />
                    {_t("changes.copyPath")}</ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
            ))}
          </aside>
        ) : null}
      </div>
    </div>
  )
}
