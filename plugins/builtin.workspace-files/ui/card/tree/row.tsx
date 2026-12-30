import { ChevronRightIcon, MoreHorizontalIcon } from "lucide-react"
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@vantaloom/ui/components/dropdown-menu"
import { cn } from "@vantaloom/ui/lib/utils"
import { ChunkedRows } from "@vantaloom/plugin-sdk/shared/chunked-rows"
import { useT } from "@vantaloom/plugin-sdk/shared/i18n"
import {
  useDragClickGuard,
  useLongPressDrag,
  useWorkbenchDragSnapshot,
  type WorkbenchDragPayload,
} from "@vantaloom/plugin-sdk/plugins/drag-drop/api"

import { NS } from "../i18n"
import { branchMatches, iconForNode, nodeIsFolder, textSearchValue } from "./helpers"
import { nodeMenuEntries } from "./node-menu-entries"
import type {
  FileTreeCreateKind,
  FileTreeMenuPrimitives,
  FileTreeNode,
  FileTreePanelLabels,
  FileTreeRoot,
  FileTreeSelectionBox,
} from "./types"

export const contextMenuPrimitives: FileTreeMenuPrimitives = {
  Item: ContextMenuItem as FileTreeMenuPrimitives["Item"],
  Separator: ContextMenuSeparator,
}
export const dropdownMenuPrimitives: FileTreeMenuPrimitives = {
  Item: DropdownMenuItem as FileTreeMenuPrimitives["Item"],
  Separator: DropdownMenuSeparator,
}

export type RowDisplay = {
  renderAccessory?: (node: FileTreeNode, state: { expanded: boolean }) => React.ReactNode
  nameClassName?: (node: FileTreeNode) => string | undefined
  folderLimit?: { threshold: number; rows: number }
}

export const ROW_HEIGHT = 26

export type RowCallbacks = {
  display: RowDisplay
  onNodeToggle: (node: FileTreeNode) => void
  onNodeSelect: (node: FileTreeNode, event?: React.MouseEvent) => void
  onNodeOpen: (node: FileTreeNode) => void
  onStartRename: (node: FileTreeNode) => void
  onRenamingNameChange: (name: string) => void
  onCommitRename: (node: FileTreeNode) => void
  onCancelRename: () => void
  onDelete: (node: FileTreeNode) => void
  onCopyPath: (target: FileTreeNode | FileTreeRoot) => void
  onRequestCreate: (
    parent: FileTreeNode | FileTreeRoot,
    root: FileTreeRoot,
    kind: FileTreeCreateKind
  ) => void
  renderNodeMenuExtras?: (
    node: FileTreeNode,
    root: FileTreeRoot,
    menu: FileTreeMenuPrimitives
  ) => React.ReactNode
  buildNodeDragPayload?: (node: FileTreeNode, root: FileTreeRoot) => WorkbenchDragPayload | null
}

export function FileTreeRow({
  node,
  root,
  depth,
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
  ...callbacks
}: {
  node: FileTreeNode
  root: FileTreeRoot
  depth: number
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
} & RowCallbacks) {
  const _t = useT(NS)
  const {
    display,
    onNodeToggle,
    onNodeSelect,
    onNodeOpen,
    onStartRename,
    onRenamingNameChange,
    onCommitRename,
    onCancelRename,
    onDelete,
    onCopyPath,
    onRequestCreate,
    renderNodeMenuExtras,
    buildNodeDragPayload,
  } = callbacks
  const isFolder = nodeIsFolder(node)
  const isExpanded = expandedSet.has(node.id)
  const isSelected = selectedSet.has(node.id)
  const isActive = activeNodeId === node.id
  const isRenaming = renamingId === node.id
  const isLoading = loadingSet.has(node.id)
  const rowElRef = React.useRef<HTMLDivElement>(null)
  const dragSnap = useWorkbenchDragSnapshot()
  const shouldSuppressClick = useDragClickGuard()
  const isUnifiedDragged =
    dragSnap.active && dragSnap.item?.id === `file-node:${node.id}`
  const ghost = Boolean(node.ghost)
  const handleRowPointerDown = useLongPressDrag({
    enabled: Boolean(buildNodeDragPayload) && !isRenaming && !node.disabled && !ghost,
    getRowElement: () => rowElRef.current,
    buildPayload: () => buildNodeDragPayload?.(node, root) ?? null,
  })
  const childNodes = node.children ?? []
  const visibleChildren = hasSearch
    ? childNodes.filter((child) => branchMatches(child, searchValue))
    : childNodes
  const matchesSelf = hasSearch ? textSearchValue(node).includes(searchValue) : true
  const shouldRenderChildren = (isExpanded || hasSearch) && visibleChildren.length > 0
  const paddingLeft = 8 + depth * 14
  const limit = display.folderLimit
  const limited = Boolean(limit && visibleChildren.length > limit.threshold)

  if (hasSearch && !matchesSelf && visibleChildren.length === 0) {
    return null
  }

  const menuEntryProps = {
    node,
    root,
    labels,
    allowCreateFile,
    allowCreateFolder,
    allowRename: allowRename && !ghost,
    allowDelete: allowDelete && !ghost,
    onOpen: onNodeOpen,
    onRename: onStartRename,
    onDelete,
    onCopyPath,
    onRequestCreate,
    renderNodeMenuExtras,
  }

  const row = (
    <div
      ref={rowElRef}
      data-slot="file-tree-row"
      data-file-tree-node-id={node.id}
      data-active={isActive ? "true" : undefined}
      data-selected={isSelected ? "true" : undefined}
      onPointerDown={handleRowPointerDown}
      className={cn(
        "group/tree-row relative flex h-[26px] w-full items-center gap-1 pr-1 text-left text-body transition-[color,background-color,opacity,box-shadow]",
        isSelected || isActive
          ? "bg-muted text-foreground"
          : "text-foreground hover:bg-muted/60",
        isUnifiedDragged && "rounded-md bg-info/[0.06] opacity-50 ring-1 ring-inset ring-info/50",
        node.disabled && "pointer-events-none opacity-50"
      )}
      style={{ paddingLeft }}
      onDoubleClick={() => onNodeOpen(node)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          onNodeOpen(node)
        }
        if (event.key === "F2") {
          event.preventDefault()
          onStartRename(node)
        }
        if (event.key === "Delete" || event.key === "Backspace") {
          event.preventDefault()
          onDelete(node)
        }
        if (event.key === "ArrowRight" && isFolder && !isExpanded) {
          event.preventDefault()
          onNodeToggle(node)
        }
        if (event.key === "ArrowLeft" && isFolder && isExpanded) {
          event.preventDefault()
          onNodeToggle(node)
        }
      }}
    >
      <IndentGuides depth={depth} />
      {node.recentlyModified && (
        <span className="absolute top-1/2 left-1 h-1.5 w-1.5 -translate-y-1/2 rounded-full bg-primary" />
      )}
      <button
        type="button"
        tabIndex={-1}
        className="flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted-foreground/10 hover:text-foreground"
        onClick={(event) => {
          event.stopPropagation()
          onNodeToggle(node)
        }}
        aria-label={isExpanded ? _t("tree.collapse") : _t("tree.expand")}
      >
        {isFolder ? (
          <ChevronRightIcon className="vtl-disclosure size-3.5" data-open={isExpanded} />
        ) : null}
      </button>

      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
        onClick={(event) => {
          if (shouldSuppressClick()) {
            event.preventDefault()
            return
          }
          onNodeSelect(node, event)
          if (isFolder && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
            onNodeToggle(node)
          } else if (
            !isFolder &&
            openFilesOnSingleClick &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.shiftKey
          ) {
            onNodeOpen(node)
          }
        }}
      >
        <FileTreeIcon node={node} open={isExpanded} />
        {isRenaming ? (
          <input
            value={renamingName}
            onChange={(event) => onRenamingNameChange(event.target.value)}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault()
                onCommitRename(node)
              }
              if (event.key === "Escape") {
                event.preventDefault()
                onCancelRename()
              }
            }}
            onBlur={() => onCommitRename(node)}
            autoFocus
            className="h-5 min-w-0 flex-1 rounded-sm border border-ring bg-background px-1 text-body outline-none"
          />
        ) : (
          <>
            <span className={cn("min-w-0 flex-1 truncate", display.nameClassName?.(node))}>{node.name}</span>
            {node.badge && <span className="shrink-0 text-muted-foreground">{node.badge}</span>}
            {node.meta && <span className="shrink-0 text-muted-foreground">{node.meta}</span>}
            {display.renderAccessory?.(node, { expanded: isExpanded })}
          </>
        )}
      </button>

      {!isRenaming && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              data-file-tree-ignore-box
              variant="ghost"
              size="icon-xs"
              className="size-6 opacity-0 group-hover/tree-row:opacity-100 data-[state=open]:opacity-100"
              onClick={(event) => event.stopPropagation()}
              aria-label={_t("tree.more")}
            >
              <MoreHorizontalIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {nodeMenuEntries({ ...menuEntryProps, menu: dropdownMenuPrimitives })}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {isLoading && (
        <span className="absolute inset-y-0 right-8 flex items-center text-label text-muted-foreground">
          {labels.loading}
        </span>
      )}
    </div>
  )

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
        <ContextMenuContent menuTarget={{ kind: "files.node", id: node.id, scope: root.id }}>
          {nodeMenuEntries({ ...menuEntryProps, menu: contextMenuPrimitives })}
        </ContextMenuContent>
      </ContextMenu>
      {isExpanded && isFolder && node.directoryError && (
        <div role="alert" className="break-all py-1 pr-2 text-label text-destructive" style={{ paddingLeft: paddingLeft + 40 }}>
          {node.directoryError}
        </div>
      )}
      {isExpanded && isFolder && isLoading && visibleChildren.length === 0 && (
        <div
          className="py-1 text-label text-muted-foreground"
          style={{ paddingLeft: paddingLeft + 40 }}
        >
          {labels.loading}
        </div>
      )}
      {shouldRenderChildren && (
        <div className="vtl-tree-children">
          <div>
            <div
              data-file-tree-limited={limited ? "true" : undefined}
              style={limited ? { maxHeight: limit!.rows * ROW_HEIGHT } : undefined}
              className={cn(limited && "overflow-y-auto overscroll-contain border-y border-border/60")}
            >
              <ChunkedRows
                items={visibleChildren}
                rowEstimate={ROW_HEIGHT}
                render={(child) => (
                  <FileTreeRow
                    key={child.id}
                    node={child}
                    root={root}
                    depth={depth + 1}
                    labels={labels}
                    expandedSet={expandedSet}
                    selectedSet={selectedSet}
                    activeNodeId={activeNodeId}
                    searchValue={searchValue}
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
                    {...callbacks}
                  />
                )}
              />
            </div>
          </div>
        </div>
      )}
    </>
  )
}

function IndentGuides({ depth }: { depth: number }) {
  if (depth <= 0) return null
  return (
    <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-0">
      {Array.from({ length: depth }).map((_, index) => (
        <span
          key={index}
          className="absolute inset-y-0 w-px bg-border/80 dark:bg-border/70"
          style={{ left: 17 + index * 14 }}
        />
      ))}
    </span>
  )
}

export function SelectionBoxOverlay({ box }: { box: FileTreeSelectionBox }) {
  const left = Math.min(box.startX, box.currentX) - box.panelLeft
  const top = Math.min(box.startY, box.currentY) - box.panelTop
  const width = Math.abs(box.currentX - box.startX)
  const height = Math.abs(box.currentY - box.startY)

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute z-50 rounded-sm border border-primary bg-primary/10 shadow-sm"
      style={{ left, top, width, height }}
    />
  )
}

function FileTreeIcon({ node, open }: { node: FileTreeNode; open: boolean }) {
  const icon = node.icon ?? iconForNode(node, open)
  return (
    <span className="flex size-4 shrink-0 items-center justify-center [&_svg]:size-4">
      {icon}
    </span>
  )
}
