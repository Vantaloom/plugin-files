import { decodeStringList, useUiState } from "@vantaloom/plugin-sdk/plugins/settings/api"
// 右侧卡片「文件」：当前对话的工作区文件树（旧版文件浏览器搬来，tree/），旁边标变更。
//
//   · 顶上一条：搜索（和「轨迹」同一个样子）、显示设置（display-menu.tsx）、全部收起、插件按钮（插槽 FILES_SLOTS.toolbar）；
//   · 树：工作区文件服务 `workspaceFiles` 给的目录 + 当前来源的变更（贡献列表 FILE_CHANGE_SOURCES）合在一起——
//     变更里有、工作区里没有的（删掉的文件、来源里提到的新路径）补成「幽灵」项；文件夹带里面的合计；
//   · 打开文件 / 看改动经对话的 Cordis 事件交给标签页；改名 / 新建 / 删除 / 移动交给文件服务。

import * as React from "react"
import { FoldVerticalIcon, SearchIcon, XIcon } from "lucide-react"

import { toast } from "@vantaloom/ui/components/sonner"
import { copyTextToClipboard } from "@vantaloom/ui/lib/clipboard"
import { cn } from "@vantaloom/ui/lib/utils"
import { Hint } from "@vantaloom/plugin-sdk/shared/hint"
import { Slot, useContributions, useWorkbench } from "@vantaloom/workbench-kernel"
import { CompanionPanel } from "@vantaloom/plugin-sdk/plugins/companion/api"
import { useCurrentConversationId, useCurrentMachineName } from "@vantaloom/plugin-sdk/plugins/conversation/api"
import { CONVERSATION_EVENTS } from "@vantaloom/plugin-sdk/plugins/conversation/extension-points"
import { HeaderIconButton } from "@vantaloom/plugin-sdk/plugins/sidebar/api"

import {
  type FileChange,
  useWorkspaceFiles,
  useWorkspaceFilesValue,
  type WorkspaceFilesService,
  type WorkspaceRoot,
} from "../modules/workspace-files/api"
import { FilesDisplayMenu } from "./display-menu"
import { type FilesDisplaySettings, useFilesDisplay } from "./display-settings"
import {
  FILE_CHANGE_SOURCES,
  type FileChangeSourceArgs,
  type FileChangeSourceEntry,
} from "../modules/workspace-files/extension-points"
import {
  FILE_NODE_ACTIONS,
  type FileNodeActionContext,
  type FileNodeActionEntry,
  FILES_SLOTS,
  type FilesToolbarContext,
} from "../modules/companion-files/extension-points"
import { useRevealRequest } from "./reveal"
import { FileManagerItem } from "../viewer/file-manager-action"
import { FileTreePanel, type FileTreeNode, type FileTreeRoot } from "./tree/file-tree"
import type { FileTreeMenuPrimitives } from "./tree/types"
import { EmptyState } from "@vantaloom/plugin-sdk/shared/empty-state"
import { t, useT, useTranslateLabel } from "@vantaloom/plugin-sdk/shared/i18n"
import { OverlayLoadingBar, PanelLoadingState } from "@vantaloom/plugin-sdk/shared/loading-state"
import { fileTokenRaw } from "@vantaloom/plugin-sdk/plugins/composer/prompt-tokens"
import type { WorkbenchDragPayload } from "@vantaloom/plugin-sdk/plugins/drag-drop/api"
import { NS, MESSAGES } from "./i18n"
import { compareText } from "@vantaloom/plugin-sdk/shared/collate"

const EMPTY_CHANGES: readonly FileChange[] = []
/** 装着改动的文件夹不超过这么多个时，第一次打开把它们全展开；多了只展开最外一层。 */
const AUTO_EXPAND_DIRS = 60

/* -------------------------------------------------------------------------- */
/* 工作区 + 变更 → 树                                                             */
/* -------------------------------------------------------------------------- */

const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "")
const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1)

function sortNodes(nodes: FileTreeNode[]): FileTreeNode[] {
  return nodes.sort((a, b) => {
    const af = a.kind === "folder" ? 0 : 1
    const bf = b.kind === "folder" ? 0 : 1
    return af - bf || compareText(a.name, b.name, "en", { sensitivity: "base" })
  })
}

/**
 * 工作区目录 + 当前来源的变更 → 一棵树（文件夹带合计；只列有变更的就把其余剪掉）。
 *
 * 只往下走展开了的文件夹（open = 展开着的文件夹路径；null = 全走，搜索时要）：几万个文件的工作区以前每次都整个走一遍、
 * 建几万个节点（压测：五万个文件时打开文件卡片要十几秒）。没展开的文件夹里的变更照样挂上（合计、只看变更都要它），
 * 展开时再按目录列出全部。
 */
function makeTreeNodeId(rootId: string, relPath: string, multiRoot: boolean): string {
  return multiRoot ? `${rootId}::${relPath}` : relPath
}

function splitTreeNodeId(nodeId: string, defaultRootId: string): { rootId: string; relPath: string } {
  const sep = nodeId.indexOf("::")
  if (sep > 0) {
    return { rootId: nodeId.slice(0, sep), relPath: nodeId.slice(sep + 2) }
  }
  return { rootId: defaultRootId, relPath: nodeId }
}

function buildTree(
  service: WorkspaceFilesService,
  root: WorkspaceRoot,
  changes: ReadonlyMap<string, FileChange>,
  onlyChanged: boolean,
  open: ReadonlySet<string> | null,
  loadingIds: string[],
  multiRoot = false
): FileTreeRoot {
  const byPath = new Map<string, FileTreeNode>()
  const top: FileTreeNode[] = []
  const childrenOf = (dir: string): FileTreeNode[] => (dir ? byPath.get(dir)!.children! : top)

  const walk = (dir: string): string | undefined => {
    const entries = service.list(root.id, dir)
    const error = service.directoryError?.(root.id, dir)
    if (error) return error
    if (service.isDirLoading?.(root.id, dir)) {
      loadingIds.push(dir ? makeTreeNodeId(root.id, dir, multiRoot) : root.id)
    }
    for (const entry of entries ?? []) {
      const nid = makeTreeNodeId(root.id, entry.path, multiRoot)
      const ro = Boolean(root.readOnly)
      const node: FileTreeNode =
        entry.kind === "folder"
          ? { id: nid, name: entry.name, path: entry.path, kind: "folder", children: [], ...(ro ? { readonly: true } : {}) }
          : { id: nid, name: entry.name, path: entry.path, kind: "file", ...(ro ? { readonly: true } : {}) }
      byPath.set(entry.path, node)
      childrenOf(dir).push(node)
      if (entry.kind === "folder" && (open === null || open.has(nid) || open.has(entry.path))) {
        node.directoryError = walk(entry.path)
      }
    }
  }
  const directoryError = walk("")

  // 变更里有、树里还没有的：补上（中间缺的文件夹也补）。文件夹只是没走到（没展开）就不是「已删掉」的灰行。
  const ensureFolder = (dir: string): void => {
    if (!dir || byPath.has(dir)) return
    ensureFolder(parentOf(dir))
    const ghost = service.list(root.id, dir) === undefined
    const nid = makeTreeNodeId(root.id, dir, multiRoot)
    const node: FileTreeNode = { id: nid, name: baseName(dir), path: dir, kind: "folder", children: [], ...(ghost ? { ghost } : {}) }
    byPath.set(dir, node)
    childrenOf(parentOf(dir)).push(node)
  }
  for (const change of changes.values()) {
    const existing = byPath.get(change.path)
    if (existing) {
      existing.change = change
      continue
    }
    ensureFolder(parentOf(change.path))
    const nid = makeTreeNodeId(root.id, change.path, multiRoot)
    const node: FileTreeNode = {
      id: nid,
      name: baseName(change.path),
      path: change.path,
      kind: "file",
      change,
      ghost: change.status === "deleted",
      readonly: change.status === "deleted",
    }
    byPath.set(change.path, node)
    childrenOf(parentOf(change.path)).push(node)
  }

  // 文件夹的合计（自下而上）；只列有变更的就剪掉没有变更的分支。
  const settle = (nodes: FileTreeNode[]): { additions: number; deletions: number; files: number } => {
    const sum = { additions: 0, deletions: 0, files: 0 }
    for (const node of nodes) {
      if (node.children) {
        const inner = settle(node.children)
        if (inner.files > 0) node.totals = inner
        sum.additions += inner.additions
        sum.deletions += inner.deletions
        sum.files += inner.files
      } else if (node.change) {
        sum.additions += node.change.additions ?? 0
        sum.deletions += node.change.deletions ?? 0
        sum.files += 1
      }
    }
    if (onlyChanged) {
      const kept = nodes.filter((node) => (node.children ? Boolean(node.totals) : Boolean(node.change)))
      nodes.splice(0, nodes.length, ...kept)
    }
    sortNodes(nodes)
    return sum
  }
  settle(top)

  return {
    id: root.id,
    name: root.scratchpad ? t(NS, "root.scratchpad") : root.name,
    path: root.displayPath,
    title: root.displayPath,
    directoryError,
    readonly: Boolean(root.readOnly),
    children: top,
  }
}

/** 文件服务变了就 +1（树按它重算；服务的目录是一层一层给的，单看根目录那一层的引用不够）。 */
function useServiceTick(service: WorkspaceFilesService): number {
  const [tick, setTick] = React.useState(0)
  React.useEffect(() => service.subscribe(() => setTick((value) => value + 1)), [service])
  return tick
}

/* -------------------------------------------------------------------------- */
/* 变更标记                                                                      */
/* -------------------------------------------------------------------------- */

const STATUS_LETTER: Record<FileChange["status"], { letter: string; className: string; label: string }> = {
  added: { letter: "A", className: "text-success-ink", label: MESSAGES.zh["status.added"] },
  modified: { letter: "M", className: "text-warning-ink", label: MESSAGES.zh["status.modified"] },
  deleted: { letter: "D", className: "text-destructive", label: MESSAGES.zh["status.deleted"] },
  renamed: { letter: "R", className: "text-info-ink", label: MESSAGES.zh["status.renamed"] },
}

function LineStat({ additions, deletions, muted }: { additions?: number; deletions?: number; muted?: boolean }) {
  if (!additions && !deletions) return null
  return (
    <span className={cn("flex shrink-0 items-center gap-1 font-mono text-label tabular-nums", muted && "opacity-70")}>
      {additions ? <span className="text-success-ink">+{additions}</span> : null}
      {deletions ? <span className="text-destructive">−{deletions}</span> : null}
    </span>
  )
}

function ChangeMarks({
  node,
  expanded,
  settings,
}: {
  node: FileTreeNode
  expanded: boolean
  settings: FilesDisplaySettings
}) {
  const _t = useT(NS)
  const tl = useTranslateLabel()
  const lines = settings.mark !== "letter"
  const letter = settings.mark !== "lines"
  if (node.change) {
    const meta = STATUS_LETTER[node.change.status]
    return (
      <span className="ml-1 flex shrink-0 items-center gap-1.5">
        {lines ? <LineStat additions={node.change.additions} deletions={node.change.deletions} /> : null}
        {letter ? (
          <Hint label={tl(meta.label)} side="left">
            <span className={cn("w-3 text-center font-mono text-label font-semibold", meta.className)}>
              {meta.letter}
            </span>
          </Hint>
        ) : null}
      </span>
    )
  }
  if (!node.totals || !settings.folderTotals || (expanded && !settings.totalsWhenExpanded)) return null
  return (
    <Hint label={_t("tree.changedFilesCount", { count: node.totals.files })} side="left">
      <span className="ml-1 flex shrink-0 items-center gap-1.5">
        {lines ? <LineStat additions={node.totals.additions} deletions={node.totals.deletions} muted /> : null}
        {letter ? (
          <span className="flex items-center gap-1 text-label text-muted-foreground tabular-nums">
            <span className="size-1.5 rounded-full bg-warning" />
            {node.totals.files}
          </span>
        ) : null}
      </span>
    </Hint>
  )
}

const NAME_BY_STATUS: Record<FileChange["status"], string> = {
  added: "text-success-ink",
  modified: "text-warning-ink",
  deleted: "text-destructive line-through decoration-destructive/60",
  renamed: "text-info-ink",
}

/* -------------------------------------------------------------------------- */
/* 树                                                                            */
/* -------------------------------------------------------------------------- */

/** 按当前来源取变更：一个来源一个组件（换来源时整个重挂，来源钩子的顺序不会乱）。 */
function SourceChanges({
  source,
  args,
  children,
}: {
  source: FileChangeSourceEntry
  args: FileChangeSourceArgs
  children: (changes: readonly FileChange[]) => React.ReactNode
}) {
  return <>{children(source.useChanges(args))}</>
}

function FilesTree({
  workspaceRoots,
  conversationId,
  primaryChanges,
  settings,
  query,
  expanded,
  onExpandedChange,
}: {
  workspaceRoots: readonly WorkspaceRoot[]
  conversationId: string | null
  primaryChanges: readonly FileChange[]
  settings: FilesDisplaySettings
  query: string
  expanded: string[]
  onExpandedChange: (ids: string[], seed?: boolean) => void
}) {
  const _t = useT(NS)
  const tl = useTranslateLabel()
  const ctx = useWorkbench()
  const service = useWorkspaceFiles()
  const tick = useServiceTick(service)
  const actions = useContributions<FileNodeActionEntry>(FILE_NODE_ACTIONS)
  const root = workspaceRoots[0]!
  const multiRoot = workspaceRoots.length > 1
  const rootById = React.useMemo(
    () => new Map(workspaceRoots.map((r) => [r.id, r])),
    [workspaceRoots]
  )
  const primaryChangeMap = React.useMemo(
    () => new Map(primaryChanges.map((change) => [change.path, change])),
    [primaryChanges]
  )
  // 搜索时整棵树都要走（要在没展开的文件夹里找）；平时只走展开了的。
  const openDirs = React.useMemo(() => (query ? null : new Set(expanded)), [query, expanded])
  const { roots, loadingIds } = React.useMemo(
    () => {
      const loadingIds: string[] = []
      const roots = workspaceRoots.map((wr, idx) => {
        const chMap =
          idx === 0
            ? primaryChangeMap
            : wr.scratchpad || wr.agentNative
              ? new Map<string, FileChange>()
              : new Map(
                  service
                    .gitChanges(wr.id, settings.source === "branch" ? "branch" : "uncommitted")
                    .map((c) => [c.path, c])
                )
        return buildTree(
          service,
          wr,
          chMap,
          settings.onlyChanged && settings.showChanges,
          openDirs,
          loadingIds,
          multiRoot
        )
      })
      return { roots, loadingIds }
    },
    // tick：文件服务变了要重算
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [service, workspaceRoots, primaryChangeMap, settings.onlyChanged, settings.showChanges, settings.source, tick, openDirs, multiRoot]
  )
  const changes = primaryChanges

  // 第一次有变更时把装着变更的文件夹展开（之后由用户自己开合）。改动多（装着改动的文件夹超过 AUTO_EXPAND_DIRS 个）
  // 时只展开最外一层：几千个改动散在上千个文件夹里，全展开就是把半个仓库摊开（压测：十万个节点、打开十几秒）。
  const seededRef = React.useRef(false)
  React.useEffect(() => {
    if (seededRef.current || changes.length === 0) return
    seededRef.current = true
    const dirs = new Set<string>()
    for (const change of changes) {
      let dir = parentOf(change.path)
      while (dir) {
        dirs.add(dir)
        dir = parentOf(dir)
      }
    }
    const seed = dirs.size > AUTO_EXPAND_DIRS ? [...dirs].filter((dir) => !dir.includes("/")) : [...dirs]
    onExpandedChange([...new Set([...expanded, ...seed])], true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changes])

  // 「定位到这一项」：展开它上面的文件夹、选中、滚到看得见。
  const reveal = useRevealRequest()
  const [selected, setSelected] = React.useState<string[]>([])
  const [active, setActive] = React.useState<string | undefined>(undefined)
  const panelRef = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    if (!reveal) return
    // 带工作根的完整路径：落在哪个工作根里就在哪棵树里定位（几个工作根时节点 id 带根，L68 回复里的文件引用会走到这里）；
    // 相对路径按第一个工作根。
    let path = reveal.path.replace(/\\/g, "/").replace(/\/+$/, "")
    let target = root
    const lower = path.toLowerCase()
    let matched = ""
    for (const wr of workspaceRoots) {
      const base = wr.displayPath.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()
      if (base.length > matched.length && (lower === base || lower.startsWith(`${base}/`))) {
        matched = base
        target = wr
      }
    }
    if (matched) path = path.slice(matched.length + 1)
    const dirs: string[] = []
    for (let dir = path; dir; dir = parentOf(dir)) dirs.push(makeTreeNodeId(target.id, dir, multiRoot))
    const nodeId = path ? makeTreeNodeId(target.id, path, multiRoot) : target.id
    onExpandedChange([...new Set([...expanded, target.id, ...dirs])])
    setSelected([nodeId])
    setActive(nodeId)
    requestAnimationFrame(() => {
      panelRef.current
        ?.querySelector<HTMLElement>(`[data-file-tree-node-id="${CSS.escape(nodeId)}"]`)
        ?.scrollIntoView({ block: "center" })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal?.seq])

  const fullPathFor = React.useCallback((wr: WorkspaceRoot, path: string) => {
    const separator = wr.displayPath.includes("\\") ? "\\" : "/"
    const base = wr.displayPath.replace(/[\\/]$/, "")
    return path ? `${base}${separator}${path.split("/").join(separator)}` : wr.displayPath
  }, [])

  function fileManagerItem(wr: WorkspaceRoot, path: string, { Item }: FileTreeMenuPrimitives) {
    const machineId = ctx.backend.normalizeNodeId(wr.machine)
    return (
      <FileManagerItem
        Item={Item}
        machineId={machineId}
        reveal={() => ctx.machineFiles.revealPath({ id: machineId }, [fullPathFor(wr, path)])}
      />
    )
  }

  const resolveWsRoot = React.useCallback(
    (nodeOrRootId: string): WorkspaceRoot => {
      if (rootById.has(nodeOrRootId)) return rootById.get(nodeOrRootId)!
      const { rootId } = splitTreeNodeId(nodeOrRootId, root.id)
      return rootById.get(rootId) ?? root
    },
    [root, rootById]
  )

  const actionTarget = (node: FileTreeNode, treeRoot: FileTreeRoot): FileNodeActionContext => ({
    root: rootById.get(treeRoot.id) ?? resolveWsRoot(node.id),
    path: node.path,
    name: node.name,
    isFolder: node.kind === "folder",
    change: node.change,
    conversationId,
  })

  const renderAccessory = React.useCallback(
    (node: FileTreeNode, state: { expanded: boolean }) =>
      settings.showChanges ? <ChangeMarks node={node} expanded={state.expanded} settings={settings} /> : null,
    [settings]
  )
  const nameClassName = React.useCallback(
    (node: FileTreeNode) =>
      settings.showChanges && node.change ? NAME_BY_STATUS[node.change.status] : node.ghost ? "text-muted-foreground" : undefined,
    [settings.showChanges]
  )
  const folderLimit = React.useMemo(
    () => (settings.limitFolders ? { threshold: settings.limitThreshold, rows: settings.limitRows } : undefined),
    [settings.limitFolders, settings.limitThreshold, settings.limitRows]
  )

  function openFile(groupId: string, wr: WorkspaceRoot, node: FileTreeNode) {
    ctx.emit(CONVERSATION_EVENTS.openFile, groupId, {
      name: node.name,
      path: multiRoot ? fullPathFor(wr, node.path) : node.path,
      machineId: wr.machine,
      rootId: wr.id,
    })
  }

  return (
    // 窄屏时文件树是标签浮层的打开入口，移向下一个文件时取消之前的延迟收起。
    <div ref={panelRef} data-peek-anchor="tabs" className="relative flex min-h-0 flex-1 flex-col">
      <OverlayLoadingBar active={loadingIds.length > 0} />
      <FileTreePanel
        loadingIds={loadingIds}
        roots={roots}
        showToolbar={false}
        showSearch={false}
        allowCreateFile={true}
        allowCreateFolder={true}
        allowRename={true}
        allowDelete={true}
        searchValue={query}
        expandedIds={expanded}
        onExpandedChange={onExpandedChange}
        selectedIds={selected}
        onSelectionChange={(selection) => setSelected(selection.nodes.map((node) => node.id))}
        activeNodeId={active}
        onActiveNodeChange={(node) => setActive(node?.id)}
        className="min-h-0 flex-1"
        renderAccessory={renderAccessory}
        nameClassName={nameClassName}
        folderLimit={folderLimit}
        onCreateNode={(parent, kind, name) => {
          const isRootTarget = rootById.has(parent.id)
          const wr = isRootTarget ? rootById.get(parent.id)! : resolveWsRoot(parent.id)
          if (wr.readOnly) {
            toast.error(_t("tree.readOnlyRoot"))
            return
          }
          const dir = isRootTarget ? "" : "kind" in parent && parent.kind !== "folder" ? parentOf(parent.path) : parent.path
          if (kind === "folder") {
            service.createFolder(wr.id, dir, name)
          } else {
            service.createFile(wr.id, dir, name)
          }
          const relPath = dir ? `${dir}/${name}` : name
          return makeTreeNodeId(wr.id, relPath, multiRoot)
        }}
        onRenameNode={(node, nextName) => {
          if (node.ghost) return
          const wr = resolveWsRoot(node.id)
          if (wr.readOnly) {
            toast.error(_t("tree.readOnlyRoot"))
            return
          }
          service.rename(wr.id, node.path, nextName)
        }}
        onDeleteNodes={(nodesToDelete) => {
          const pathsByRoot = new Map<string, string[]>()
          let hitReadOnly = false
          for (const node of nodesToDelete) {
            if (node.ghost) continue
            const wr = resolveWsRoot(node.id)
            if (wr.readOnly) {
              hitReadOnly = true
              continue
            }
            const list = pathsByRoot.get(wr.id) ?? []
            list.push(node.path)
            pathsByRoot.set(wr.id, list)
          }
          if (hitReadOnly) toast.error(_t("tree.readOnlyRoot"))
          for (const [rid, paths] of pathsByRoot) {
            service.remove(rid, paths)
          }
        }}
        onOpenNode={(node, treeRoot) => {
          if (node.kind === "folder" || node.ghost || !conversationId) return
          const wr = rootById.get(treeRoot.id) ?? resolveWsRoot(node.id)
          openFile(conversationId, wr, node)
        }}
        buildRootDragPayload={(treeRoot): WorkbenchDragPayload | null => {
          const wr = rootById.get(treeRoot.id) ?? root
          const token = fileTokenRaw(wr.displayPath, true)
          if (!token) return null
          return {
            id: `file-root:${treeRoot.id}`,
            title: wr.name,
            iconKind: "folder",
            composerToken: token,
            canDropOnTabs: false,
          }
        }}
        buildNodeDragPayload={(node, treeRoot): WorkbenchDragPayload | null => {
          if (node.ghost) return null
          const isFolder = node.kind === "folder"
          const wr = rootById.get(treeRoot.id) ?? resolveWsRoot(node.id)
          const fp = fullPathFor(wr, node.path)
          const token = fileTokenRaw(fp, isFolder)
          if (!token) return null
          return {
            id: `file-node:${node.id}`,
            title: node.name,
            iconKind: isFolder ? "folder" : "file",
            composerToken: token,
            canDropOnTabs: !isFolder,
            tabDropLabel: _t("drag.openInTab"),
            onDropToTabs: !isFolder
              ? (groupId) => {
                  ctx.tabs.ensureGroup(groupId)
                  ctx.tabs.setPaneOpen(true)
                  if (!ctx.tabs.getLayout().fits) {
                    ctx.tabs.setPeek(true)
                  }
                  openFile(groupId, wr, node)
                  ctx.shell.record("files", `拖拽在标签页打开文件 -> ${fp}`)
                }
              : undefined,
          }
        }}
        onCopyPath={(target) => {
          const wr = rootById.get(target.id) ?? resolveWsRoot(target.id)
          const path = rootById.has(target.id) ? "" : target.path
          const fp = fullPathFor(wr, path)
          void copyTextToClipboard(fp)
            .then((ok) => {
              if (!ok) toast.error(_t("tree.copyFailed"))
            })
            .catch(() => {
              toast.error(_t("tree.copyFailed"))
            })
          ctx.shell.record("files", `复制路径 ${fp}`)
        }}
        renderRootMenuExtras={(treeRoot, menu) => {
          const wr = rootById.get(treeRoot.id)
          return wr && fileManagerItem(wr, "", menu)
        }}
        renderNodeMenuExtras={(node, treeRoot, menu: FileTreeMenuPrimitives) => {
          const target = actionTarget(node, treeRoot)
          const shown = actions.filter((action) => !action.when || action.when(target))
          const { Item, Separator } = menu
          return (
            <>
              {!node.ghost && fileManagerItem(target.root, node.path, menu)}
              {shown.length > 0 && <Separator />}
              {shown.map((action) => {
                const Icon = action.icon
                return (
                  <Item key={action.id} onSelect={() => action.run(target)}>
                    {Icon ? <Icon /> : null}
                    {tl(action.label, NS)}
                  </Item>
                )
              })}
            </>
          )
        }}
      />
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* 整块                                                                          */
/* -------------------------------------------------------------------------- */

function FilesView({ workspaceRoots, conversationId }: { workspaceRoots: readonly WorkspaceRoot[]; conversationId: string | null }) {
  const _t = useT(NS)
  const root = workspaceRoots[0]!
  const [settings] = useFilesDisplay()
  const sources = useContributions<FileChangeSourceEntry>(FILE_CHANGE_SOURCES)
  const source = sources.find((entry) => entry.id === settings.source) ?? sources[0]
  const [query, setQuery] = React.useState("")
  const treeKey = JSON.stringify([conversationId, ...workspaceRoots.map(r => [r.machine, r.id])])
  const [records, updateRecords] = useUiState(
    { namespace: "builtin.workspace-files.tree", backendOnly: true }, "expanded",
    (raw): Array<{ key: string; dirs: string[] }> => Array.isArray(raw) ? raw.filter(item => typeof item?.key === "string") : []
  )
  const saved = records.find(item => item.key === treeKey)
  const expanded = React.useMemo(() => saved ? [...decodeStringList(saved.dirs)] : workspaceRoots.map(r => r.id), [saved, workspaceRoots])
  const setExpanded = (dirs: string[], seed = false) => updateRecords(previous => {
    if (seed && previous.some(item => item.key === treeKey)) return previous
    return [...previous.filter(item => item.key !== treeKey), { key: treeKey, dirs }].slice(-64)
  })
  const args = React.useMemo<FileChangeSourceArgs>(() => ({ conversationId, root }), [conversationId, root])
  const toolbarContext = React.useMemo<FilesToolbarContext>(() => ({ conversationId, root }), [conversationId, root])

  const tree = (changes: readonly FileChange[]) => (
    <FilesTree
      workspaceRoots={workspaceRoots}
      conversationId={conversationId}
      primaryChanges={changes}
      settings={settings}
      query={query}
      expanded={expanded}
      onExpandedChange={setExpanded}
    />
  )

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-0.5 pr-2 pb-1.5 pl-2">
        <label className="mr-1 flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-border bg-background px-2.5 focus-within:border-ring/60">
          <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query) {
                event.stopPropagation()
                setQuery("")
              }
            }}
            placeholder={_t("tree.searchPlaceholder")}
            className="min-w-0 flex-1 bg-transparent text-body text-foreground outline-none placeholder:text-muted-foreground/70"
          />
          {query ? (
            <Hint label={_t("tree.clear")} side="top">
              <button
                type="button"
                aria-label={_t("tree.clear")}
                onClick={() => setQuery("")}
                className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground hover:text-foreground [&_svg]:size-3.5"
              >
                <XIcon />
              </button>
            </Hint>
          ) : null}
        </label>
        <FilesDisplayMenu />
        <HeaderIconButton label={_t("tree.collapseAll")} onClick={() => setExpanded(workspaceRoots.map((r) => r.id))}>
          <FoldVerticalIcon />
        </HeaderIconButton>
        <Slot<FilesToolbarContext> id={FILES_SLOTS.toolbar} context={toolbarContext} />
      </div>
      {settings.showChanges && source ? (
        <SourceChanges key={source.id} source={source} args={args}>
          {tree}
        </SourceChanges>
      ) : (
        tree(EMPTY_CHANGES)
      )}
    </div>
  )
}

export function FilesCompanionPanel() {
  const _t = useT(NS)
  const conversationId = useCurrentConversationId()
  const machine = useCurrentMachineName()
  const roots = useWorkspaceFilesValue(
    React.useCallback((service: WorkspaceFilesService) => service.roots(conversationId), [conversationId])
  )
  const isBootstrapping = useWorkspaceFilesValue(
    React.useCallback((service: WorkspaceFilesService) => service.isBootstrapping?.() ?? false, [])
  )
  return (
    <CompanionPanel
      header={{
        panelId: "files",
        machine,
        title: _t("panel.title"),
      }}
      scroll={false}
    >
      {roots.length > 0 ? (
        <FilesView key={roots[0]!.id} workspaceRoots={roots} conversationId={conversationId} />
      ) : isBootstrapping ? (
        <PanelLoadingState label={_t("loading.workspace")} showBar />
      ) : (
        <EmptyState compact description={_t("panel.noWorkspace")} className="h-full" />
      )}
    </CompanionPanel>
  )
}
