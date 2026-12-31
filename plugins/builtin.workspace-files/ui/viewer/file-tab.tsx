// 文件标签页（标签类型 "file"）。2026-12-01 用户照参照图定的样子，表头从左到右：
//   侧栏按钮（打开左边的面板：速览 / 搜索）→ 文件名 → 版本时间（下拉选别的版本看）→ ……右边：复制（下拉：内容 / 文字 /
//   路径）、比较版本（打开后文件名那里换成第二个版本下拉，两边都选了下面就显示两版的差异）、显示原文（Markdown、SVG
//   这类画出来和原文不一样的）、下载、在对话框内引用。
// 正文按贡献列表 FILE_PREVIEWERS 选预览器画；比较用「改动」标签同一个差异查看器（旧版搬来的 diff/）。

import * as React from "react"
import {
  ArrowLeftRightIcon,
  CheckIcon,
  CodeXmlIcon,
  Columns2Icon,
  CopyIcon,
  DownloadIcon,
  FolderIcon,
  GitCompareArrowsIcon,
  LinkIcon,
  MessageSquareQuoteIcon,
  PanelLeftOpenIcon,
  TypeIcon,
} from "lucide-react"
import { toast } from "@vantaloom/ui/components/sonner"

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@vantaloom/ui/components/context-menu"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@vantaloom/ui/components/dropdown-menu"
import { copyTextToClipboard } from "@vantaloom/ui/lib/clipboard"
import { cn } from "@vantaloom/ui/lib/utils"
import { Slot, type TabRenderProps, useContributions, useTabsLayout, useWorkbench } from "@vantaloom/workbench-kernel"
import { CONVERSATION_EVENTS } from "@vantaloom/plugin-sdk/plugins/conversation/extension-points"
import {
  type FileVersion,
  FileTypeIcon,
  useWorkspaceFilesValue,
  type WorkspaceRoot,
} from "../modules/workspace-files/api"
import { EmptyState } from "@vantaloom/plugin-sdk/shared/empty-state"
import { CodeDiffSkeleton, PanelLoadingState } from "@vantaloom/plugin-sdk/shared/loading-state"
import { MENU_CONTENT_CLASS } from "@vantaloom/plugin-sdk/shared/menu"

import { useElementSize } from "./diff/diff-model"
import type { DiffTabViewerView } from "./diff/diff-types"
import {
  CompareBody,
  downloadFileLikeContent,
  imageToPng,
  writeClipboard,
} from "./file-clipboard-and-compare"
import {
  FILE_PREVIEWERS,
  FILE_VIEWER_SLOTS,
  type FilePreviewerEntry,
  type FileTabContext,
} from "../modules/file-viewer/extension-points"
import { CodeView } from "./code-view"
import { useNoteOpened, useFilePanelMode } from "./panel-store"
import { TabHeader, TabHeaderButton, TabHeaderSpacer, TabHeaderTitle } from "@vantaloom/plugin-sdk/shared/tab-header"

import { isAbsolutePath, MachineFileTab } from "./machine-file-tab"
import { buildFileTabOpenOptions, resolveFileTabWorkspaceRoot } from "./file-ref-open-core"
import { canonicalPathInRoot } from "./file-ref-resolve"
import { absolutePath, baseName, fileTabTitle, focusOf, toRootRelative } from "./parts"
import { FileSidePanel, SIDE_PANEL_WIDTH } from "./side-panel"
import { mergeVersions, useHistoryContent, useHistoryVersions } from "./history-versions"
import { useFileInPageSearch } from "./use-file-in-page-search"
import { VersionMenu } from "./version-menu"
import { useT } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS } from "./i18n"

export { fileTabTitle }

const EMPTY_VERSIONS: readonly FileVersion[] = []
/** 标签页区比这窄时，左边的面板叠在文件上面而不是把正文挤窄。 */
const DOCK_MIN_WIDTH = SIDE_PANEL_WIDTH + 320

function Empty({ children }: { children: React.ReactNode }) {
  return <EmptyState description={children} />
}

export function FileTabView(props: TabRenderProps) {
  const _t = useT(NS)
  const roots = useWorkspaceFilesValue(React.useCallback((service) => service.roots(props.groupId), [props.groupId]))
  const isBootstrapping = useWorkspaceFilesValue(
    React.useCallback((service) => service.isBootstrapping?.() ?? false, [])
  )
  const { rawPath, paramMachine, inRoot, root } = resolveFileTabWorkspaceRoot(roots, props.tab.params, isAbsolutePath)
  // An absolute path in none of the workspaces (an image the agent read in a temp folder…): read it off the machine.
  if (!inRoot && isAbsolutePath(rawPath)) {
    const focus = focusOf(props.tab.params)
    return (
      <MachineFileTab
        active={props.active}
        groupId={props.groupId}
        path={rawPath}
        machine={paramMachine}
        focusLine={focus?.line}
        focusKey={focus?.nonce}
      />
    )
  }
  if (!root) {
    if (isBootstrapping) {
      return <PanelLoadingState label={_t("loading.fileContent")} detail={rawPath} showBar />
    }
    return <Empty>{_t("file.noWorkspace")}</Empty>
  }
  const normalizedPath = inRoot ? canonicalPathInRoot(rawPath, inRoot) : rawPath
  return <FileTab {...props} root={root} path={toRootRelative(normalizedPath, root)} />
}

/* -------------------------------------------------------------------------- */
/* 标签                                                                          */
/* -------------------------------------------------------------------------- */

function FileTab({ tab, groupId, active, root, path }: TabRenderProps & { root: WorkspaceRoot; path: string }) {
  const _t = useT(NS)
  const ctx = useWorkbench()
  const layout = useTabsLayout()
  const name = baseName(path)

  const workspaceVersions = useWorkspaceFilesValue(
    React.useCallback((service) => service.versions(root.id, path) ?? EMPTY_VERSIONS, [root.id, path])
  )
  // 工作区 / 提交以外的版本（会话里智能体改动前后的快照等，见 history-versions.ts）；文件再变（工作区版本清单刷新）就重拉。
  const history = useHistoryVersions(groupId, root, path, workspaceVersions)
  const versions = React.useMemo(
    () => mergeVersions(workspaceVersions, history.versions),
    [workspaceVersions, history.versions]
  )
  const versionsStatus = useWorkspaceFilesValue(
    React.useCallback((service) => service.versionsStatus?.(root.id, path) ?? "ready", [root.id, path])
  )
  const [versionId, setVersionId] = React.useState<string>()
  const current = versions.find((version) => version.id === versionId) ?? versions[0]
  const currentWs = current?.kind === "history" ? undefined : current
  const currentHistory = useHistoryContent(groupId, root, path, current, history.sources)
  const wsContent = useWorkspaceFilesValue(
    React.useCallback((service) => (currentWs ? service.read(root.id, path, currentWs.id) : undefined), [root.id, path, currentWs])
  )
  const wsContentStatus = useWorkspaceFilesValue(
    React.useCallback(
      (service) =>
        currentWs
          ? (service.contentStatus?.(root.id, path, currentWs.id) ?? (service.read(root.id, path, currentWs.id) ? "ready" : "missing"))
          : "loading",
      [root.id, path, currentWs]
    )
  )
  const content = current?.kind === "history" ? currentHistory.content : wsContent
  const contentStatus = current?.kind === "history" ? currentHistory.status : wsContentStatus

  // 比较：文件名那里换成第二个版本下拉（compareId），两边都选了才显示差异；旧的在左、新的在右。
  const [comparing, setComparing] = React.useState(false)
  const [compareId, setCompareId] = React.useState<string>()
  const other = comparing ? versions.find((version) => version.id === compareId) : undefined
  const otherWs = other?.kind === "history" ? undefined : other
  const otherHistory = useHistoryContent(groupId, root, path, other, history.sources)
  const otherWsContent = useWorkspaceFilesValue(
    React.useCallback((service) => (otherWs ? service.read(root.id, path, otherWs.id) : undefined), [root.id, path, otherWs])
  )
  const otherWsContentStatus = useWorkspaceFilesValue(
    React.useCallback(
      (service) =>
        otherWs
          ? (service.contentStatus?.(root.id, path, otherWs.id) ?? (service.read(root.id, path, otherWs.id) ? "ready" : "missing"))
          : "ready",
      [root.id, path, otherWs]
    )
  )
  const otherContent = other?.kind === "history" ? otherHistory.content : otherWsContent
  const otherContentStatus = other?.kind === "history" ? otherHistory.status : otherWsContentStatus
  const [view, setView] = React.useState<DiffTabViewerView>("unified")
  const showDiff = Boolean(comparing && current && other && content && otherContent)
  const [older, newer] =
    other && current && other.at > current.at ? [current, other] : [other, current]
  const olderContent = older === current ? content : otherContent
  const newerContent = newer === current ? content : otherContent

  const previewers = useContributions<FilePreviewerEntry>(FILE_PREVIEWERS)
  const previewer = content ? previewers.find((entry) => entry.match(path, content)) : undefined
  const [raw, setRaw] = React.useState(false)
  const showRaw = raw && Boolean(previewer?.rendered)
  // 带行号打开的：画出来的预览（Markdown、SVG、HTML）没有行，换成原文再跳。
  const focus = focusOf(tab.params)
  const rendered = Boolean(previewer?.rendered)
  React.useEffect(() => {
    if (focus && rendered) setRaw(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在要跳的行（nonce）变了时
  }, [focus?.nonce, rendered])

  const [panel, setPanel] = useFilePanelMode(groupId)
  const [sizeRef, size] = useElementSize<HTMLDivElement>()
  const overlay = size.width > 0 && size.width < DOCK_MIN_WIDTH

  useNoteOpened(groupId, path, active)

  /* ---- 搜索 ---- */
  const scrollerRef = React.useRef<HTMLDivElement>(null)
  const contentRef = React.useRef<HTMLDivElement>(null)
  const search = useFileInPageSearch({
    tabId: tab.id,
    activeSearchPanel: panel === "search",
    scrollerRef,
    contentRef,
    deps: [content, showRaw, showDiff],
  })

  /* ---- 动作 ---- */
  const [copied, setCopied] = React.useState(false)
  const flashCopied = (ok: boolean, what: string) => {
    if (!ok) return
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
    ctx.shell.record("file-viewer", `复制${what} ${path}`)
  }
  const copyContent = async () => {
    if (!content) return
    try {
      let ok = false
      let what = _t("file.content")
      if (content.kind === "image" && content.url) {
        what = _t("file.image")
        ok = await writeClipboard({ "image/png": await imageToPng(content.url) })
      } else if (content.kind === "text" && previewer?.id === "svg" && !showRaw) {
        what = _t("file.image")
        const src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(content.text ?? "")}`
        ok = await writeClipboard({ "image/png": await imageToPng(src) })
      } else if (content.kind === "text" && previewer?.rendered && !showRaw && contentRef.current) {
        ok = await writeClipboard({
          "text/html": new Blob([contentRef.current.innerHTML], { type: "text/html" }),
          "text/plain": new Blob([content.text ?? ""], { type: "text/plain" }),
        })
      } else if (content.kind === "text") {
        ok = await copyTextToClipboard(content.text ?? "")
      }
      if (ok) {
        flashCopied(true, what)
      } else {
        toast.error(_t("changes.copyFailed"))
      }
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : _t("changes.copyFailed")
      toast.error(msg)
    }
  }
  const quote = () => {
    ctx.emit(CONVERSATION_EVENTS.insertIntoComposer, groupId, `@"${path}"`)
    // 输入框被标签页挡着（铺满 / 叠放）就让开。
    if (layout.maximized) ctx.tabs.setMaximized(false)
    else if (!layout.fits) ctx.tabs.setPeek(false)
    ctx.shell.record("file-viewer", `在对话框内引用 ${path}`)
  }
  const openHere = (next: string) => {
    if (next === path) return
    const rawMachine = root.machine || (typeof tab.params?.machine === "string" ? tab.params.machine : undefined)
    ctx.tabs.open(
      groupId,
      "file",
      buildFileTabOpenOptions({
        path: next,
        rootId: root.id,
        machine: rawMachine,
        replaceTabId: tab.id,
        normalizeNodeId: ctx.backend?.normalizeNodeId,
      })
    )
  }
  const handleVersionChange = (nextId: string) => {
    if (nextId === current?.id) return
    setVersionId(nextId)
  }
  const toggleCompare = () => {
    setComparing((on) => !on)
    setCompareId(undefined)
  }

  const slotContext: FileTabContext = { groupId, tabId: tab.id, root, path, content }

  /* ---- 正文 ---- */
  let body: React.ReactNode
  // 没有版本可读（文件已删、从没提交过）时 contentStatus 只是占位的 "loading"：不能拿它判加载中，否则一直转圈。
  if (!content && (versionsStatus === "loading" || (current !== undefined && contentStatus === "loading"))) {
    body = <CodeDiffSkeleton label={_t("loading.fileContent")} detail={path} lines={7} className="flex-1" />
  } else if (!content && (contentStatus === "error" || versionsStatus === "error")) {
    body = <Empty>{ctx.workspaceFiles.fileError?.(root.id, path, currentWs?.id) || _t("file.loadError")}</Empty>
  } else if (versions.length === 0 || !current) {
    body = <Empty>{_t("file.notFound")}</Empty>
  } else if (!content) {
    body = <Empty>{_t("file.cannotReadVersion")}</Empty>
  } else if (comparing && other && !otherContent && otherContentStatus === "loading") {
    body = <CodeDiffSkeleton label={_t("loading.fileContent")} detail={path} lines={7} className="flex-1" />
  } else if (comparing && other && !otherContent && otherContentStatus === "error") {
    body = <Empty>{ctx.workspaceFiles.fileError?.(root.id, path, otherWs?.id) || _t("file.loadError")}</Empty>
  } else if (showDiff && olderContent && newerContent) {
    body = <CompareBody path={path} older={olderContent} newer={newerContent} view={size.width < 640 ? "unified" : view} />
  } else {
    body = (
      <div
        ref={scrollerRef}
        tabIndex={0}
        aria-label={_t("file.contentOf", { name })}
        className="min-h-0 flex-1 overflow-auto bg-background outline-none"
      >
        <div
          ref={contentRef}
          key={`${content.versionId}-${showRaw}`}
          className={cn("vtl-view-fade-in min-h-full", previewer?.fill && !showRaw && "h-full")}
        >
          {showRaw || !previewer ? (
            <CodeView text={content.text ?? ""} path={path} focusLine={focus?.line} focusKey={focus?.nonce} />
          ) : (
            previewer.render({ root, path, content, active, focusLine: focus?.line, focusKey: focus?.nonce })
          )}
        </div>
      </div>
    )
  }

  return (
    <div
      ref={sizeRef}
      className="relative flex min-h-0 min-w-0 flex-1"
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "f") {
          event.preventDefault()
          setPanel("search")
        }
      }}
    >
      {panel ? (
        <FileSidePanel
          key={panel}
          mode={panel}
          setMode={setPanel}
          root={root}
          path={path}
          conversationId={groupId}
          onOpen={openHere}
          search={search}
          overlay={overlay}
        />
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col">
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <TabHeader>
          {panel && !overlay ? null : (
            <TabHeaderButton label={_t("file.openSidebar")} onClick={() => setPanel("quick")}>
              <PanelLeftOpenIcon />
            </TabHeaderButton>
          )}
          {comparing ? (
            <>
              <VersionMenu
                label={_t("file.compareVersion")}
                versions={versions}
                value={compareId}
                onChange={setCompareId}
                placeholder={_t("file.selectCompareVersion")}
                disabledId={current?.id}
              />
              <ArrowLeftRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/70" />
            </>
          ) : (
            <TabHeaderTitle
              title={path}
              icon={<FileTypeIcon name={name} className="size-4 shrink-0" />}
              className="max-w-[min(48%,22rem)]"
            >
              {name}
            </TabHeaderTitle>
          )}
          <VersionMenu
            label={_t("file.version")}
            versions={versions}
            value={current?.id}
            onChange={handleVersionChange}
            disabledId={comparing ? compareId : undefined}
            loading={versionsStatus === "loading"}
            loadingLabel={_t("loading.versions")}
          />
          <TabHeaderSpacer />
          <Slot<FileTabContext> id={FILE_VIEWER_SLOTS.headerActions} context={slotContext} />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <TabHeaderButton label={_t("file.copy")} disabled={!content}>
                {copied ? <CheckIcon className="text-success-ink" /> : <CopyIcon />}
              </TabHeaderButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className={MENU_CONTENT_CLASS}>
              <DropdownMenuItem disabled={!content || content.kind === "binary"} onSelect={() => void copyContent()}>
                <CopyIcon />
                {_t("file.copyContent")}</DropdownMenuItem>
              {content?.kind === "text" ? (
                <DropdownMenuItem onSelect={() => void copyTextToClipboard(content.text ?? "").then((ok) => flashCopied(ok, _t("file.text")))}>
                  <TypeIcon />
                  {_t("file.copyText")}</DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => void copyTextToClipboard(path).then((ok) => flashCopied(ok, _t("file.path")))}>
                <LinkIcon />
                {_t("changes.copyPath")}</DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => void copyTextToClipboard(absolutePath(path, root)).then((ok) => flashCopied(ok, _t("file.fullPath")))}
              >
                <FolderIcon />
                {_t("file.copyFullPath")}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <TabHeaderButton
            label={comparing ? _t("file.exitCompare") : _t("file.compare")}
            pressed={comparing}
            disabled={versions.length < 2}
            onClick={toggleCompare}
          >
            <GitCompareArrowsIcon />
          </TabHeaderButton>
          {showDiff ? (
            size.width < 640 ? null : (
              <TabHeaderButton
                label={view === "split" ? _t("file.switchUnified") : _t("file.switchSplit")}
                pressed={view === "split"}
                onClick={() => setView(view === "split" ? "unified" : "split")}
              >
                <Columns2Icon />
              </TabHeaderButton>
            )
          ) : previewer?.rendered ? (
            <TabHeaderButton label={raw ? _t("file.showRendered") : _t("file.showSource")} pressed={raw} onClick={() => setRaw(!raw)}>
              <CodeXmlIcon />
            </TabHeaderButton>
          ) : null}
          <TabHeaderButton
            label={_t("file.download")}
            disabled={!content || (content.kind !== "text" && !content.url)}
            onClick={() => content && downloadFileLikeContent(name, content)}
          >
            <DownloadIcon />
          </TabHeaderButton>
          <TabHeaderButton label={_t("file.quoteInChat")} onClick={quote}>
            <MessageSquareQuoteIcon />
          </TabHeaderButton>
            </TabHeader>
          </ContextMenuTrigger>
          <ContextMenuContent menuTarget={{ kind: "files.file", id: path, scope: root.id }} className="min-w-44">
            <ContextMenuItem
              disabled={!content || content.kind === "binary"}
              onSelect={() => void copyContent()}
            >
              <CopyIcon />
              {_t("file.copyContent")}</ContextMenuItem>
            <ContextMenuItem onSelect={() => void copyTextToClipboard(path).then((ok) => flashCopied(ok, _t("file.path")))}>
              <LinkIcon />
              {_t("changes.copyPath")}</ContextMenuItem>
            <ContextMenuItem
              onSelect={() => void copyTextToClipboard(absolutePath(path, root)).then((ok) => flashCopied(ok, _t("file.fullPath")))}
            >
              <FolderIcon />
              {_t("file.copyFullPath")}</ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={quote}>
              <MessageSquareQuoteIcon />
              {_t("file.quoteInChat")}</ContextMenuItem>
            <ContextMenuItem
              disabled={!content || (content.kind !== "text" && !content.url)}
              onSelect={() => content && downloadFileLikeContent(name, content)}
            >
              <DownloadIcon />
              {_t("file.download")}</ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
        <div className={cn("flex min-h-0 flex-1 flex-col")}>{body}</div>
      </div>
    </div>
  )
}
