import * as React from "react"
import {
  CheckIcon,
  Columns2Icon,
  CopyIcon,
  FileTextIcon,
  LinkIcon,
  MessageSquareQuoteIcon,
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@vantaloom/ui/components/dropdown-menu"
import { toast } from "@vantaloom/ui/components/sonner"
import { copyTextToClipboard } from "@vantaloom/ui/lib/clipboard"
import { type TabRenderProps, useManagedPlugins, useTabsLayout, useWorkbench } from "@vantaloom/workbench-kernel"

import { CONVERSATION_EVENTS } from "@vantaloom/plugin-sdk/plugins/conversation/extension-points"
import type { GitReposService } from "../../../builtin.git-repos/ui/modules/git-repos/api"
import { useUiState } from "@vantaloom/plugin-sdk/plugins/settings/api"
import { useConversation } from "@vantaloom/plugin-sdk/plugins/conversation-data/api"
import { FileTypeIcon, useWorkspaceFilesValue } from "../modules/workspace-files/api"
import { t, useT } from "@vantaloom/plugin-sdk/shared/i18n"
import { CodeDiffSkeleton } from "@vantaloom/plugin-sdk/shared/loading-state"
import { MENU_CONTENT_CLASS } from "@vantaloom/plugin-sdk/shared/menu"
import { TabHeader, TabHeaderButton, TabHeaderSpacer, TabHeaderTitle } from "@vantaloom/plugin-sdk/shared/tab-header"

import { parseUnifiedDiff, useElementSize } from "./diff/diff-model"
import type { DiffTabViewerView } from "./diff/diff-types"
import { DiffTabViewer } from "./diff/diff-viewer"
import { buildFileTabOpenOptions } from "./file-ref-open-core"
import { NS } from "./i18n"
import { baseName, toRootRelative } from "./parts"
import { decodeDiffView, decodeFlag, DIFF_TAB_VIEW_KEY, DIFF_TAB_WRAP_KEY, TAB_CHANGES_UI_STATE } from "./ui-state"


export function diffTabTitle(params?: Readonly<Record<string, unknown>>): string {
  const path = typeof params?.path === "string" ? params.path : ""
  const name = baseName(path.replace(/\\/g, "/"))
  if (!name) return t(NS, "diffTab.title")
  const commitHash = typeof params?.commitHash === "string" && params.commitHash ? params.commitHash.slice(0, 7) : ""
  if (typeof params?.inlineDiff === "string") return `${name} · ${t(NS, "diffTab.editTitle")}`
  return commitHash ? `${name} · ${commitHash}` : `${name} · ${t(NS, "diffTab.title")}`
}

const NOOP_UNSUB = () => () => {}

function useOptionalGitDiff(repoId: string, commitHash: string, path: string): {
  diff: string | undefined
  loading: boolean
} {
  const ctx = useWorkbench()
  const plugins = useManagedPlugins()
  const gitSvc = React.useMemo(
    () => (ctx as unknown as { gitRepos?: GitReposService }).gitRepos,
    [ctx, plugins]
  )

  const subscribe = React.useCallback(
    (listener: () => void) => (gitSvc && repoId ? gitSvc.subscribe(listener) : NOOP_UNSUB()),
    [gitSvc, repoId]
  )
  const getDiff = React.useCallback(() => {
    if (!gitSvc || !repoId || !path) return undefined
    return commitHash ? gitSvc.commitDiff(repoId, commitHash, path) : gitSvc.workingDiff(repoId, path)
  }, [gitSvc, repoId, commitHash, path])

  const getLoading = React.useCallback(() => {
    if (!gitSvc || !repoId || !path) return false
    return commitHash
      ? (gitSvc.isCommitDiffLoading?.(repoId, commitHash, path) ?? false)
      : (gitSvc.isWorkingDiffLoading?.(repoId, path) ?? false)
  }, [gitSvc, repoId, commitHash, path])

  const diff = React.useSyncExternalStore(subscribe, getDiff, getDiff)
  const loading = React.useSyncExternalStore(subscribe, getLoading, getLoading)
  return { diff, loading }
}

export function DiffTabView({ tab, groupId }: TabRenderProps) {
  const _t = useT(NS)
  const ctx = useWorkbench()
  const layout = useTabsLayout()
  const [sizeRef, size] = useElementSize<HTMLDivElement>()

  const rawPath = typeof tab.params?.path === "string" ? tab.params.path : ""
  const repoId = typeof tab.params?.repoId === "string" ? tab.params.repoId : ""
  const commitHash = typeof tab.params?.commitHash === "string" ? tab.params.commitHash : ""
  const rootIdParam = typeof tab.params?.rootId === "string" ? tab.params.rootId : ""
  const scope = tab.params?.scope === "branch" ? "branch" : "uncommitted"
  const paramAdditions = typeof tab.params?.additions === "number" ? tab.params.additions : undefined
  const paramDeletions = typeof tab.params?.deletions === "number" ? tab.params.deletions : undefined
  const paramBinary = Boolean(tab.params?.binary)
  // 对话里一次编辑的 diff 原文（见 OpenDiffTabRequest.inlineDiff）：有它就只显示它，不去 Git / 工作区取。
  const { events } = useConversation(groupId)
  const edit = tab.params?.editId
  const inlineDiff = React.useMemo(() => {
    if (typeof tab.params?.inlineDiff === "string") return tab.params.inlineDiff
    if (typeof edit !== "string") return undefined
    for (const event of events) {
      if (event.diff && (event.mutationId ?? event.id) === edit) return event.diff
      const file = event.files?.find(item => (item.mutationId ?? event.mutationId ?? item.id) === edit &&
        (item.path ?? item.name) === rawPath)
      if (file?.diff) return file.diff
    }
    // 尚未加载该轮时不把当前工作区的差异冒充为历史编辑。
    return ""
  }, [tab.params, edit, events, rawPath])

  const roots = useWorkspaceFilesValue(React.useCallback((s) => s.roots(groupId), [groupId]))
  const root = roots.find((r) => r.id === rootIdParam) ?? roots[0]
  const relPath = root ? toRootRelative(rawPath, root) : rawPath.replace(/\\/g, "/")
  const name = baseName(relPath) || _t("diffTab.title")

  const gitResult = useOptionalGitDiff(inlineDiff === undefined ? repoId : "", commitHash, relPath)

  const wsDiff = useWorkspaceFilesValue(
    React.useCallback(
      (s) => (inlineDiff === undefined && !repoId && root && relPath ? s.fileDiff(root.id, relPath, scope) : undefined),
      [inlineDiff, repoId, root, relPath, scope]
    )
  )
  const wsDiffStatus = useWorkspaceFilesValue(
    React.useCallback(
      (s) =>
        inlineDiff === undefined && !repoId && root && relPath ? (s.diffStatus?.(root.id, relPath, scope) ?? "ready") : "ready",
      [inlineDiff, repoId, root, relPath, scope]
    )
  )

  const diffText = inlineDiff ?? (repoId ? gitResult.diff : wsDiff?.diff)
  const isBinary = paramBinary || Boolean(inlineDiff === undefined && !repoId && wsDiff?.binary)
  const isLoading = inlineDiff === undefined && (repoId ? gitResult.loading : wsDiffStatus === "loading")

  // 行内 / 并排、换行：后端界面状态 builtin.tab-changes（L73）。
  const [view, setView] = useUiState(TAB_CHANGES_UI_STATE, DIFF_TAB_VIEW_KEY, decodeDiffView)
  const [wrap, setWrap] = useUiState(TAB_CHANGES_UI_STATE, DIFF_TAB_WRAP_KEY, decodeFlag)
  const [copied, setCopied] = React.useState(false)

  const narrow = size.width > 0 && size.width < 600
  const effectiveView: DiffTabViewerView = narrow ? "unified" : view

  const toggleView = () => setView((prev) => (prev === "split" ? "unified" : "split"))

  const toggleWrap = () => setWrap((prev) => !prev)

  const parsedLines = React.useMemo(() => (diffText ? parseUnifiedDiff(diffText) : []), [diffText])
  const computedStats = React.useMemo(() => {
    if (paramAdditions !== undefined || paramDeletions !== undefined) {
      return { additions: paramAdditions ?? 0, deletions: paramDeletions ?? 0 }
    }
    let add = 0
    let del = 0
    for (const l of parsedLines) {
      if (l.type === "insert") add++
      else if (l.type === "delete") del++
    }
    return { additions: add, deletions: del }
  }, [paramAdditions, paramDeletions, parsedLines])

  const copyDiff = async () => {
    if (!diffText) return
    const ok = await copyTextToClipboard(diffText)
    if (ok) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
      toast.success(_t("diffTab.copiedDiff"))
    } else {
      toast.error(_t("changes.copyFailed"))
    }
  }

  const copyPath = async () => {
    const ok = await copyTextToClipboard(relPath)
    if (ok) toast.success(_t("changes.copiedPath"))
    else toast.error(_t("changes.copyFailed"))
  }

  const openFile = () => {
    ctx.tabs.open(
      groupId,
      "file",
      buildFileTabOpenOptions({
        path: relPath,
        rootId: root?.id,
        machine: root?.machine,
        normalizeNodeId: ctx.backend?.normalizeNodeId,
      })
    )
  }

  const quote = () => {
    ctx.emit(CONVERSATION_EVENTS.insertIntoComposer, groupId, `@"${relPath}"`)
    if (layout.maximized) ctx.tabs.setMaximized(false)
    else if (!layout.fits) ctx.tabs.setPeek(false)
  }

  const badgeLabel = commitHash
    ? _t("diffTab.commitBadge", { hash: commitHash.slice(0, 7) })
    : inlineDiff !== undefined
      ? _t("diffTab.editBadge")
      : _t("diffTab.uncommitted")

  return (
    <div ref={sizeRef} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <TabHeader>
            <TabHeaderTitle
              title={relPath}
              icon={<FileTypeIcon name={name} className="size-4 shrink-0" />}
              className="max-w-[min(46%,22rem)]"
            >
              {name}
            </TabHeaderTitle>
            <span className="shrink-0 rounded-sm border border-border/60 bg-muted/40 px-1.5 py-0.5 font-mono text-caption text-muted-foreground">
              {badgeLabel}
            </span>
            <DiffStat additions={computedStats.additions} deletions={computedStats.deletions} />
            <TabHeaderSpacer />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <TabHeaderButton label={_t("file.copy")}>
                  {copied ? <CheckIcon className="text-success-ink" /> : <CopyIcon />}
                </TabHeaderButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className={MENU_CONTENT_CLASS}>
                <DropdownMenuItem disabled={!diffText} onSelect={() => void copyDiff()}>
                  <CopyIcon />
                  {_t("diffTab.copyDiff")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void copyPath()}>
                  <LinkIcon />
                  {_t("changes.copyPath")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {narrow ? null : (
              <TabHeaderButton
                label={view === "split" ? _t("changes.splitHint") : _t("changes.unifiedHint")}
                pressed={view === "split"}
                onClick={toggleView}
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
            <TabHeaderButton label={_t("changes.openFile")} onClick={openFile}>
              <FileTextIcon />
            </TabHeaderButton>
            <TabHeaderButton label={_t("file.quoteInChat")} onClick={quote}>
              <MessageSquareQuoteIcon />
            </TabHeaderButton>
          </TabHeader>
        </ContextMenuTrigger>
        <ContextMenuContent menuTarget={{ kind: "files.diff", id: tab.id, scope: groupId }} className="min-w-44">
          <ContextMenuItem disabled={!diffText} onSelect={() => void copyDiff()}>
            <CopyIcon />
            {_t("diffTab.copyDiff")}
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => void copyPath()}>
            <LinkIcon />
            {_t("changes.copyPath")}
          </ContextMenuItem>
          <ContextMenuSeparator />
          {narrow ? null : (
            <ContextMenuItem onSelect={toggleView}>
              <Columns2Icon />
              {view === "split" ? _t("changes.unified") : _t("changes.split")}
            </ContextMenuItem>
          )}
          <ContextMenuItem onSelect={toggleWrap}>
            <WrapTextIcon />
            {wrap ? _t("changes.disableWrap") : _t("changes.enableWrap")}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={openFile}>
            <FileTextIcon />
            {_t("changes.openFile")}
          </ContextMenuItem>
          <ContextMenuItem onSelect={quote}>
            <MessageSquareQuoteIcon />
            {_t("file.quoteInChat")}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>

      <div className="flex min-h-0 flex-1 flex-col bg-background">
        {isLoading ? (
          <CodeDiffSkeleton label={_t("loading.diff")} detail={relPath} lines={7} className="flex-1" />
        ) : !repoId && wsDiffStatus === "error" ? (
          <div className="grid min-h-0 flex-1 place-items-center p-6 text-body text-destructive">
            {(root && ctx.workspaceFiles.diffError?.(root.id, relPath, scope)) || _t("diffTab.loadError")}
          </div>
        ) : isBinary ? (
          <div className="grid min-h-0 flex-1 place-items-center p-6 text-body text-muted-foreground">
            {_t("changes.binaryNoDiff")}
          </div>
        ) : !diffText || parsedLines.length === 0 ? (
          <div className="grid min-h-0 flex-1 place-items-center p-6 text-body text-muted-foreground">
            {_t("changes.noTextDiffInSection")}
          </div>
        ) : (
          <DiffTabViewer
            file={{ name, path: relPath }}
            diff={diffText}
            view={effectiveView}
            wrap={wrap}
            className="h-full border-0"
          />
        )}
      </div>
    </div>
  )
}
