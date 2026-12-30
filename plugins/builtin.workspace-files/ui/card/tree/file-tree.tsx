import {
  ChevronsDownUpIcon,
  FilePlusIcon,
  FolderPlusIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  XIcon,
} from "lucide-react"
import * as React from "react"

import { Button } from "@vantaloom/ui/components/button"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@vantaloom/ui/components/context-menu"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@vantaloom/ui/components/input-group"
import { cn } from "@vantaloom/ui/lib/utils"
import { useT } from "@vantaloom/plugin-sdk/shared/i18n"

import { NS } from "../i18n"
import {
  cloneRoots,
  findRoot,
  insertChild,
  joinPath,
  nodeIsFolder,
  parentPath,
  removeNodes,
  updateNode,
  useControlledArray,
} from "./helpers"
import { RootBranch } from "./root-branch-header"
import { type RowDisplay, SelectionBoxOverlay } from "./row"
import {
  defaultLabels,
  type FileTreeCreateKind,
  type FileTreeNode,
  type FileTreeNodeKind,
  type FileTreePanelLabels,
  type FileTreePanelProps,
  type FileTreePlatform,
  type FileTreeRoot,
  type FileTreeSelection,
} from "./types"
import { useFileTreeSelection } from "./use-file-tree-selection"

function pickUniqueUntitledName(
  existingChildren: readonly FileTreeNode[] | undefined,
  kind: FileTreeCreateKind,
  tFn: (key: string, params?: Record<string, string | number>) => string
): string {
  const used = new Set((existingChildren ?? []).map((n) => n.name.toLowerCase()))
  const first = kind === "folder" ? tFn("tree.untitledFolder") : tFn("tree.untitledFile")
  if (!used.has(first.toLowerCase())) return first
  for (let index = 2; index < 10_000; index += 1) {
    const candidate =
      kind === "folder"
        ? tFn("tree.untitledFolderIndexed", { index })
        : tFn("tree.untitledFileIndexed", { index })
    if (!used.has(candidate.toLowerCase())) return candidate
  }
  return `${first}-${Date.now()}`
}

function FileTreePanel({
  roots: rootsProp,
  defaultRoots,
  activeRootId,
  defaultActiveRootId,
  activeNodeId,
  defaultActiveNodeId,
  selectedIds,
  defaultSelectedIds,
  expandedIds,
  defaultExpandedIds,
  searchValue,
  defaultSearchValue,
  loadingIds,
  labels: labelsProp,
  allowMultiSelect = true,
  allowCreateFile = true,
  allowCreateFolder = true,
  allowRename = true,
  allowDelete = true,
  allowBoxSelect = true,
  openFilesOnSingleClick = true,
  showSearch = true,
  showToolbar = true,
  compact = false,
  onActiveRootChange,
  onActiveNodeChange,
  onSelectionChange,
  onExpandedChange,
  onSearchValueChange,
  onOpenNode,
  onLoadChildren,
  onCreateNode,
  onRequestCreate,
  onRenameNode,
  onDeleteNodes,
  onCopyPath,
  onRefresh,
  renderNodeMenuExtras,
  renderRootMenuExtras,
  renderAccessory,
  nameClassName,
  folderLimit,
  buildNodeDragPayload,
  buildRootDragPayload,
  className,
  sidebarClassName,
  style,
}: FileTreePanelProps) {
  const _t = useT(NS)
  const localizedLabels: FileTreePanelLabels = React.useMemo(
    () => ({
      ...defaultLabels,
      title: _t("panel.title"),
      search: _t("tree.searchFilesPlaceholder"),
      newFile: _t("tree.newFile"),
      newFolder: _t("tree.newFolder"),
      refresh: _t("tree.refresh"),
      collapseAll: _t("tree.collapseAllAlt"),
      rename: _t("tree.rename"),
      delete: _t("status.deleted"),
      copyPath: _t("tree.copyPath"),
      open: _t("tree.open"),
      empty: _t("tree.empty"),
      noResults: _t("tree.noMatches"),
      loading: _t("tree.loading"),
      ...labelsProp,
    }),
    [_t, labelsProp]
  )

  const display = React.useMemo<RowDisplay>(
    () => ({ renderAccessory, nameClassName, folderLimit }),
    [renderAccessory, nameClassName, folderLimit]
  )
  const panelRef = React.useRef<HTMLDivElement>(null)
  const [internalRoots, setInternalRoots] = React.useState(() => cloneRoots(defaultRoots ?? []))
  const roots = rootsProp ?? internalRoots
  const firstRootId = roots[0]?.id
  const [internalActiveRootId, setInternalActiveRootId] = React.useState(defaultActiveRootId ?? firstRootId)
  const currentRootId = activeRootId ?? internalActiveRootId ?? firstRootId
  const activeRoot = findRoot(roots, currentRootId)

  const [currentExpandedIds, setInternalExpandedIds] = useControlledArray(
    expandedIds,
    defaultExpandedIds,
    firstRootId ? [firstRootId] : []
  )
  const [internalSearchValue, setInternalSearchValue] = React.useState(defaultSearchValue ?? "")
  const currentSearchValue = searchValue ?? internalSearchValue
  const [renamingId, setRenamingId] = React.useState<string>()
  const [renamingName, setRenamingName] = React.useState("")
  const createCounterRef = React.useRef(0)

  const loadingSet = React.useMemo(() => new Set(loadingIds), [loadingIds])
  const expandedSet = React.useMemo(() => new Set(currentExpandedIds), [currentExpandedIds])
  const hasSearch = currentSearchValue.trim().length > 0

  React.useEffect(() => {
    if (!activeRootId && !internalActiveRootId && firstRootId) {
      setInternalActiveRootId(firstRootId)
    }
  }, [activeRootId, firstRootId, internalActiveRootId])

  function updateRoots(updater: (roots: FileTreeRoot[]) => FileTreeRoot[]) {
    if (!rootsProp) {
      setInternalRoots((previous) => updater(previous))
    }
  }

  function setExpanded(nextIds: string[]) {
    if (expandedIds === undefined) {
      setInternalExpandedIds(nextIds)
    }
    onExpandedChange?.(nextIds)
  }

  function setActiveRoot(nextRootId: string) {
    if (activeRootId === undefined) {
      setInternalActiveRootId(nextRootId)
    }
    onActiveRootChange?.(nextRootId)
  }

  function setSearch(nextValue: string) {
    if (searchValue === undefined) {
      setInternalSearchValue(nextValue)
    }
    onSearchValueChange?.(nextValue)
  }

  const selection = useFileTreeSelection({
    panelRef,
    roots,
    activeRoot,
    expandedSet,
    currentSearchValue,
    activeNodeId,
    defaultActiveNodeId,
    selectedIds,
    defaultSelectedIds,
    allowMultiSelect,
    allowBoxSelect,
    onActiveNodeChange,
    onSelectionChange,
  })

  async function toggleNode(node: FileTreeNode) {
    if (!nodeIsFolder(node) || !activeRoot) return

    if (expandedSet.has(node.id)) {
      setExpanded(currentExpandedIds.filter((id) => id !== node.id))
      return
    }

    if (onLoadChildren && node.hasChildren && !node.children) {
      const children = await onLoadChildren(node, activeRoot)
      updateRoots((previousRoots) =>
        previousRoots.map((root) =>
          root.id === activeRoot.id
            ? {
                ...root,
                children: updateNode(root.children, node.id, (current) => ({
                  ...current,
                  children,
                })),
              }
            : root
        )
      )
    }

    setExpanded([...currentExpandedIds, node.id])
  }

  function toggleRoot(root: FileTreeRoot) {
    setActiveRoot(root.id)
    if (expandedSet.has(root.id)) {
      setExpanded(currentExpandedIds.filter((id) => id !== root.id))
    } else {
      setExpanded([...currentExpandedIds, root.id])
    }
  }

  function openNode(node: FileTreeNode, rootOverride?: FileTreeRoot) {
    const targetRoot = rootOverride ?? activeRoot
    if (!targetRoot || node.disabled) return
    onOpenNode?.(node, targetRoot)
  }

  function requestCreate(parent: FileTreeNode | FileTreeRoot, root: FileTreeRoot, kind: FileTreeCreateKind) {
    setActiveRoot(root.id)
    if (onRequestCreate) {
      onRequestCreate(parent, root, kind)
      return
    }
    createNode(kind, parent, root)
  }

  function createNode(
    kind: FileTreeCreateKind,
    parentOverride?: FileTreeNode | FileTreeRoot,
    targetRootOverride?: FileTreeRoot
  ) {
    const targetRoot = targetRootOverride ?? activeRoot
    if (!targetRoot || targetRoot.readonly) return

    const parent =
      parentOverride ??
      (selection.activeNode && nodeIsFolder(selection.activeNode) ? selection.activeNode : targetRoot)
    const name = pickUniqueUntitledName(parent.children, kind, _t)
    createCounterRef.current += 1
    const returnedId = onCreateNode?.(parent, kind, name)
    const createdId = returnedId || `created-${createCounterRef.current}`
    const child: FileTreeNode = {
      id: createdId,
      name,
      path: joinPath(parent.path, name),
      kind: kind === "folder" ? "folder" : "code",
      children: kind === "folder" ? [] : undefined,
    }

    updateRoots((previousRoots) =>
      previousRoots.map((root) => {
        if (root.id !== targetRoot.id) return root
        if (parent.id === root.id) {
          return { ...root, children: [child, ...root.children] }
        }
        return {
          ...root,
          children: insertChild(root.children, parent.id, child),
        }
      })
    )
    setExpanded([...new Set([...currentExpandedIds, targetRoot.id, parent.id])])
    selection.setActiveNode(child)
    selection.setSelected([child.id])
    setRenamingId(child.id)
    setRenamingName(child.name)
  }

  function startRename(node: FileTreeNode) {
    if (!allowRename || node.disabled || node.readonly) return
    setRenamingId(node.id)
    setRenamingName(node.name)
  }

  function commitRename(node: FileTreeNode) {
    const nextName = renamingName.trim()
    setRenamingId(undefined)
    if (!nextName || nextName === node.name) return

    onRenameNode?.(node, nextName)
    updateRoots((previousRoots) =>
      previousRoots.map((root) =>
        root.id === activeRoot?.id
          ? {
              ...root,
              children: updateNode(root.children, node.id, (current) => ({
                ...current,
                name: nextName,
                path: joinPath(parentPath(current.path), nextName),
              })),
            }
          : root
      )
    )
  }

  function deleteNodes(nodes: FileTreeNode[]) {
    if (!allowDelete || nodes.length === 0 || !activeRoot || activeRoot.readonly) return
    const writable = nodes.filter((node) => !node.readonly)
    if (writable.length === 0) return
    onDeleteNodes?.(writable)
    const deleteIds = new Set(writable.map((node) => node.id))
    updateRoots((previousRoots) =>
      previousRoots.map((root) =>
        root.id === activeRoot.id ? { ...root, children: removeNodes(root.children, deleteIds) } : root
      )
    )
    selection.setSelected(selection.currentSelectedIds.filter((id) => !deleteIds.has(id)))
    if (selection.currentActiveNodeId && deleteIds.has(selection.currentActiveNodeId)) {
      selection.setActiveNode(undefined)
    }
  }

  function collapseAll() {
    setExpanded(roots.map((r) => r.id))
  }

  return (
    <div
      ref={panelRef}
      data-slot="file-tree-panel"
      className={cn("relative flex min-h-0 w-full flex-col overflow-hidden", className)}
      style={style}
      onPointerDown={selection.handleBoxPointerDown}
      onPointerMove={selection.handleBoxPointerMove}
      onPointerUp={selection.handleBoxPointerUp}
      onPointerCancel={selection.cancelSelectionBox}
    >
      {showToolbar && (
        <div data-file-tree-ignore-box className="flex h-10 shrink-0 items-center gap-1 border-b px-2">
          <div className="mr-auto min-w-0 truncate px-1 text-sm font-medium">{localizedLabels.title}</div>
          {allowCreateFile && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={localizedLabels.newFile}
              onClick={() => createNode("file")}
            >
              <PlusIcon />
            </Button>
          )}
          {allowCreateFolder && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={localizedLabels.newFolder}
              onClick={() => createNode("folder")}
            >
              <FolderPlusIcon />
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={localizedLabels.refresh}
            onClick={() => activeRoot && onRefresh?.(activeRoot)}
          >
            <RefreshCwIcon />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={localizedLabels.collapseAll}
            onClick={collapseAll}
          >
            <XIcon />
          </Button>
        </div>
      )}

      {showSearch && (
        <div data-file-tree-ignore-box className="shrink-0 border-b p-2">
          <InputGroup className="h-7 rounded-md">
            <InputGroupAddon align="inline-start" className="pl-2">
              <SearchIcon className="size-3.5" />
            </InputGroupAddon>
            <InputGroupInput
              value={currentSearchValue}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={localizedLabels.search}
              className="h-7 text-xs"
            />
          </InputGroup>
        </div>
      )}

      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain", sidebarClassName)}
            data-slot="file-tree-panel-scroll"
          >
            <div className={cn("py-1", compact && "py-0.5")}>
              {roots.length === 0 && (
                <div className="px-3 py-8 text-center text-label text-muted-foreground">
                  {localizedLabels.empty}
                </div>
              )}
              {roots.map((root) => (
                <RootBranch
                  key={root.id}
                  root={root}
                  activeRoot={activeRoot}
                  labels={localizedLabels}
                  expandedSet={expandedSet}
                  selectedSet={selection.selectedSet}
                  activeNodeId={selection.currentActiveNodeId}
                  searchValue={currentSearchValue}
                  loadingSet={loadingSet}
                  compact={compact}
                  renamingId={renamingId}
                  renamingName={renamingName}
                  allowCreateFile={allowCreateFile}
                  allowCreateFolder={allowCreateFolder}
                  allowRename={allowRename}
                  allowDelete={allowDelete}
                  openFilesOnSingleClick={openFilesOnSingleClick}
                  hasSearch={hasSearch}
                  onRootToggle={toggleRoot}
                  onNodeToggle={(node) => void toggleNode(node)}
                  onNodeSelect={selection.selectNode}
                  onNodeOpen={(node) => openNode(node, root)}
                  onStartRename={startRename}
                  onRenamingNameChange={setRenamingName}
                  onCommitRename={commitRename}
                  onCancelRename={() => setRenamingId(undefined)}
                  onDelete={(node) => deleteNodes(selection.selectedActionNodes(node))}
                  onCopyPath={(target) => onCopyPath?.(target)}
                  onRequestCreate={requestCreate}
                  onRefresh={onRefresh}
                  renderNodeMenuExtras={renderNodeMenuExtras}
                  renderRootMenuExtras={renderRootMenuExtras}
                  buildNodeDragPayload={buildNodeDragPayload}
                  buildRootDragPayload={buildRootDragPayload}
                  display={display}
                />
              ))}
            </div>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent menuTarget={{ kind: "files.tree", id: activeRoot?.id }} className="min-w-44">
          {allowCreateFile && activeRoot && !activeRoot.readonly ? (
            <ContextMenuItem onSelect={() => requestCreate(activeRoot, activeRoot, "file")}>
              <FilePlusIcon />
              {localizedLabels.newFile}
            </ContextMenuItem>
          ) : null}
          {allowCreateFolder && activeRoot && !activeRoot.readonly ? (
            <ContextMenuItem onSelect={() => requestCreate(activeRoot, activeRoot, "folder")}>
              <FolderPlusIcon />
              {localizedLabels.newFolder}
            </ContextMenuItem>
          ) : null}
          {(allowCreateFile || allowCreateFolder) && activeRoot && !activeRoot.readonly ? <ContextMenuSeparator /> : null}
          <ContextMenuItem onSelect={collapseAll}>
            <ChevronsDownUpIcon />
            {localizedLabels.collapseAll}
          </ContextMenuItem>
          {activeRoot && onRefresh ? (
            <ContextMenuItem onSelect={() => onRefresh(activeRoot)}>
              <RefreshCwIcon />
              {localizedLabels.refresh}
            </ContextMenuItem>
          ) : null}
        </ContextMenuContent>
      </ContextMenu>
      {selection.selectionBox && <SelectionBoxOverlay box={selection.selectionBox} />}
    </div>
  )
}

export {
  FileTreePanel,
  type FileTreeCreateKind,
  type FileTreeNode,
  type FileTreeNodeKind,
  type FileTreePanelLabels,
  type FileTreePanelProps,
  type FileTreePlatform,
  type FileTreeRoot,
  type FileTreeSelection,
}
