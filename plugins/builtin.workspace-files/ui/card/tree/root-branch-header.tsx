import {
  ChevronRightIcon,
  CopyIcon,
  FilePlusIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  RefreshCwIcon,
} from "lucide-react"
import * as React from "react"

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@vantaloom/ui/components/context-menu"
import { cn } from "@vantaloom/ui/lib/utils"
import { ChunkedRows } from "@vantaloom/plugin-sdk/shared/chunked-rows"
import { EmptyState } from "@vantaloom/plugin-sdk/shared/empty-state"
import { Hint } from "@vantaloom/plugin-sdk/shared/hint"
import {
  useDragClickGuard,
  useLongPressDrag,
  useWorkbenchDragSnapshot,
  type WorkbenchDragPayload,
} from "@vantaloom/plugin-sdk/plugins/drag-drop/api"

import { branchMatches } from "./helpers"
import { contextMenuPrimitives, FileTreeRow, ROW_HEIGHT, type RowCallbacks } from "./row"
import type {
  FileTreeMenuPrimitives,
  FileTreePanelLabels,
  FileTreeRoot,
} from "./types"

export interface RootBranchProps extends RowCallbacks {
  root: FileTreeRoot
  activeRoot?: FileTreeRoot
  labels: FileTreePanelLabels
  expandedSet: Set<string>
  selectedSet: Set<string>
  activeNodeId?: string
  searchValue: string
  loadingSet: Set<string>
  compact: boolean
  renamingId?: string
  renamingName: string
  allowCreateFile: boolean
  allowCreateFolder: boolean
  allowRename: boolean
  allowDelete: boolean
  openFilesOnSingleClick: boolean
  hasSearch: boolean
  onRootToggle: (root: FileTreeRoot) => void
  onRefresh?: (root: FileTreeRoot) => void
  renderRootMenuExtras?: (
    root: FileTreeRoot,
    menu: FileTreeMenuPrimitives
  ) => React.ReactNode
  buildRootDragPayload?: (root: FileTreeRoot) => WorkbenchDragPayload | null
}

export function RootBranch({
  root,
  activeRoot,
  labels,
  expandedSet,
  selectedSet,
  activeNodeId,
  searchValue,
  loadingSet,
  compact,
  renamingId,
  renamingName,
  allowCreateFile,
  allowCreateFolder,
  allowRename,
  allowDelete,
  openFilesOnSingleClick,
  hasSearch,
  onRootToggle,
  onRefresh,
  renderRootMenuExtras,
  buildRootDragPayload,
  ...rowCallbacks
}: RootBranchProps) {
  const isExpanded = expandedSet.has(root.id)
  const search = searchValue.trim().toLowerCase()
  const visibleNodes = hasSearch
    ? root.children.filter((node) => branchMatches(node, search))
    : root.children
  const rootBtnRef = React.useRef<HTMLButtonElement>(null)
  const dragSnap = useWorkbenchDragSnapshot()
  const shouldSuppressClick = useDragClickGuard()
  const isRootUnifiedDragged =
    dragSnap.active && dragSnap.item?.id === `file-root:${root.id}`
  const handleRootPointerDown = useLongPressDrag({
    enabled: Boolean(buildRootDragPayload),
    getRowElement: () => rootBtnRef.current,
    buildPayload: () => buildRootDragPayload?.(root) ?? null,
  })

  const rootButton = (
    <button
      ref={rootBtnRef}
      type="button"
      onPointerDown={handleRootPointerDown}
      className={cn(
        "group flex h-[26px] w-full items-center gap-1 rounded-md px-2 text-left text-label font-medium text-muted-foreground transition-[color,background-color,opacity,box-shadow] hover:bg-muted/60 hover:text-foreground",
        activeRoot?.id === root.id && "text-foreground",
        isRootUnifiedDragged && "bg-info/[0.06] opacity-50 ring-1 ring-inset ring-info/50"
      )}
      onClick={(event) => {
        if (shouldSuppressClick()) {
          event.preventDefault()
          return
        }
        onRootToggle(root)
      }}
    >
      <span className="flex size-4 shrink-0 items-center justify-center">
        <ChevronRightIcon className="vtl-disclosure size-3.5" data-open={isExpanded} />
      </span>
      <span className="flex size-4 shrink-0 items-center justify-center [&_svg]:size-4">
        {root.icon ?? <FolderOpenIcon />}
      </span>
      <span className="min-w-0 truncate uppercase tracking-wide">{root.name}</span>
      {root.badge ? <span className="ml-1 shrink-0">{root.badge}</span> : null}
    </button>
  )

  return (
    <section data-slot="file-tree-root" className="min-w-0">
      <ContextMenu>
        <Hint label={root.title ?? root.path} side="left">
          <ContextMenuTrigger asChild>{rootButton}</ContextMenuTrigger>
        </Hint>
        <ContextMenuContent menuTarget={{ kind: "files.root", id: root.id }}>
          {allowCreateFile && !root.readonly && (
            <ContextMenuItem onSelect={() => rowCallbacks.onRequestCreate(root, root, "file")}>
              <FilePlusIcon />
              {labels.newFile}
            </ContextMenuItem>
          )}
          {allowCreateFolder && !root.readonly && (
            <ContextMenuItem onSelect={() => rowCallbacks.onRequestCreate(root, root, "folder")}>
              <FolderPlusIcon />
              {labels.newFolder}
            </ContextMenuItem>
          )}
          {(allowCreateFile || allowCreateFolder) && !root.readonly && <ContextMenuSeparator />}
          <ContextMenuItem onSelect={() => rowCallbacks.onCopyPath(root)}>
            <CopyIcon />
            {labels.copyPath}
          </ContextMenuItem>
          {onRefresh && (
            <ContextMenuItem onSelect={() => onRefresh(root)}>
              <RefreshCwIcon />
              {labels.refresh}
            </ContextMenuItem>
          )}
          {renderRootMenuExtras?.(root, contextMenuPrimitives)}
        </ContextMenuContent>
      </ContextMenu>
      {(isExpanded || hasSearch) && (
        <div className="vtl-tree-children">
          <div>
            {loadingSet.has(root.id) && visibleNodes.length === 0 && (
              <div className="px-8 py-2 text-label text-muted-foreground">
                {labels.loading}
              </div>
            )}
            {root.directoryError && (
              <div role="alert" className="break-all px-3 py-1 text-label text-destructive">{root.directoryError}</div>
            )}
            {!root.directoryError && !loadingSet.has(root.id) && visibleNodes.length === 0 && (
              <EmptyState compact description={hasSearch ? labels.noResults : labels.empty} />
            )}
            <ChunkedRows
              items={visibleNodes}
              rowEstimate={ROW_HEIGHT}
              render={(node) => (
                <FileTreeRow
                  key={node.id}
                  node={node}
                  root={root}
                  depth={0}
                  labels={labels}
                  expandedSet={expandedSet}
                  selectedSet={selectedSet}
                  activeNodeId={activeNodeId}
                  searchValue={search}
                  loadingSet={loadingSet}
                  compact={compact}
                  renamingId={renamingId}
                  renamingName={renamingName}
                  allowCreateFile={allowCreateFile && !root.readonly}
                  allowCreateFolder={allowCreateFolder && !root.readonly}
                  allowRename={allowRename && !root.readonly}
                  allowDelete={allowDelete && !root.readonly}
                  openFilesOnSingleClick={openFilesOnSingleClick}
                  hasSearch={hasSearch}
                  {...rowCallbacks}
                />
              )}
            />
          </div>
        </div>
      )}
    </section>
  )
}
