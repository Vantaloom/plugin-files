// 从 packages/ui/src/patterns/file-tree-panel/types.tsx 搬来（旧版文件浏览器），按 v3「文件」卡片改：
// 节点带上变更（文件）/ 合计（文件夹），面板多了行尾附件、名字着色、内容多的文件夹限高。

import * as React from "react"

import type { FileChange } from "../../modules/workspace-files/api"
import type { WorkbenchDragPayload } from "@vantaloom/plugin-sdk/plugins/drag-drop/api"
import { MESSAGES } from "../i18n"

type FileTreePlatform = "linux" | "mac" | "windows"

type FileTreeNodeKind =
  | "folder"
  | "file"
  | "code"
  | "image"
  | "archive"
  | "text"
  | "config"
  | "unknown"

type FileTreeNode = {
  id: string
  name: string
  path: string
  kind?: FileTreeNodeKind
  children?: FileTreeNode[]
  directoryError?: string
  hasChildren?: boolean
  icon?: React.ReactNode
  badge?: React.ReactNode
  meta?: React.ReactNode
  disabled?: boolean
  readonly?: boolean
  recentlyModified?: boolean
  /** 这个文件在当前变更来源里的变更（文件夹没有）。 */
  change?: FileChange
  /** 文件夹：里面所有层的变更合计。 */
  totals?: { additions: number; deletions: number; files: number }
  /** 工作区里已经没有了（Git 里删掉的文件），只因为变更列着。 */
  ghost?: boolean
}

type FileTreeRoot = {
  id: string
  name: string
  path: string
  platform?: FileTreePlatform
  icon?: React.ReactNode
  /** 来源标注（本机 / 机器名 / 挂载名 chip），渲染在根行名字右侧。 */
  badge?: React.ReactNode
  /** 根行 hover 提示（完整路径等）。 */
  title?: string
  readonly?: boolean
  children: FileTreeNode[]
  directoryError?: string
}

/**
 * 菜单原语集：同一份菜单项定义在 右键 ContextMenu 与「...」DropdownMenu
 * 两种宿主里都能渲染（两套 Radix 原语 API 形状一致，样式已统一）。
 */
type FileTreeMenuPrimitives = {
  Item: React.ComponentType<React.ComponentProps<"div"> & {
    onSelect?: (event: Event) => void
    variant?: "default" | "destructive"
    disabled?: boolean
  }>
  Separator: React.ComponentType<{ className?: string }>
}

type FileTreeCreateKind = "file" | "folder"

type FileTreePanelLabels = {
  title: React.ReactNode
  search: string
  newFile: string
  newFolder: string
  refresh: string
  collapseAll: string
  rename: string
  delete: string
  copyPath: string
  open: string
  empty: React.ReactNode
  noResults: React.ReactNode
  loading: React.ReactNode
}

type FileTreeSelection = {
  root?: FileTreeRoot
  node?: FileTreeNode
  nodes: FileTreeNode[]
}

type FileTreeSelectionBox = {
  startX: number
  startY: number
  currentX: number
  currentY: number
  panelLeft: number
  panelTop: number
}

type FileTreePanelProps = {
  roots?: FileTreeRoot[]
  defaultRoots?: FileTreeRoot[]
  activeRootId?: string
  defaultActiveRootId?: string
  activeNodeId?: string
  defaultActiveNodeId?: string
  selectedIds?: string[]
  defaultSelectedIds?: string[]
  expandedIds?: string[]
  defaultExpandedIds?: string[]
  searchValue?: string
  defaultSearchValue?: string
  loadingIds?: string[]
  labels?: Partial<FileTreePanelLabels>
  allowMultiSelect?: boolean
  allowCreateFile?: boolean
  allowCreateFolder?: boolean
  allowRename?: boolean
  allowDelete?: boolean
  allowBoxSelect?: boolean
  openFilesOnSingleClick?: boolean
  showSearch?: boolean
  showToolbar?: boolean
  compact?: boolean
  onActiveRootChange?: (rootId: string) => void
  onActiveNodeChange?: (node?: FileTreeNode) => void
  onSelectionChange?: (selection: FileTreeSelection) => void
  onExpandedChange?: (ids: string[]) => void
  onSearchValueChange?: (value: string) => void
  onOpenNode?: (node: FileTreeNode, root: FileTreeRoot) => void
  onLoadChildren?: (
    node: FileTreeNode,
    root: FileTreeRoot
  ) => FileTreeNode[] | Promise<FileTreeNode[]>
  onCreateNode?: (
    parent: FileTreeNode | FileTreeRoot,
    kind: FileTreeCreateKind,
    name: string
  ) => string | void
  /**
   * 受控数据源（roots prop）下的新建入口：右键菜单「新建文件/文件夹」调它，
   * 由 app 自己收名字（弹窗）+ 调后端 + 刷新。未提供时退回内部乐观 createNode。
   */
  onRequestCreate?: (
    parent: FileTreeNode | FileTreeRoot,
    root: FileTreeRoot,
    kind: FileTreeCreateKind
  ) => void
  onRenameNode?: (node: FileTreeNode, name: string) => void
  onDeleteNodes?: (nodes: FileTreeNode[]) => void
  onCopyPath?: (target: FileTreeNode | FileTreeRoot) => void
  onRefresh?: (root: FileTreeRoot) => void
  /** 追加进节点菜单尾部的自定义项（右键与「...」两处同时生效）。 */
  renderNodeMenuExtras?: (
    node: FileTreeNode,
    root: FileTreeRoot,
    menu: FileTreeMenuPrimitives
  ) => React.ReactNode
  /** 追加进根行右键菜单尾部的自定义项。 */
  renderRootMenuExtras?: (
    root: FileTreeRoot,
    menu: FileTreeMenuPrimitives
  ) => React.ReactNode
  /** 行尾的附件（变更标记、合计…）；expanded = 这个文件夹现在展开着。 */
  renderAccessory?: (node: FileTreeNode, state: { expanded: boolean }) => React.ReactNode
  /** 名字的额外样式（按变更着色、删掉的划线）。 */
  nameClassName?: (node: FileTreeNode) => string | undefined
  /** 内容多的文件夹限高：子项超过 threshold 个时最多露 rows 行，在里面滚动。 */
  folderLimit?: { threshold: number; rows: number }
  /** 统一长按拖拽载荷构造器（文件/文件夹拖入对话框或标签页，不移动磁盘文件）。 */
  buildNodeDragPayload?: (node: FileTreeNode, root: FileTreeRoot) => WorkbenchDragPayload | null
  buildRootDragPayload?: (root: FileTreeRoot) => WorkbenchDragPayload | null
  className?: string
  sidebarClassName?: string
  style?: React.CSSProperties
}

// 缺省文案是中文（界面统一 zh-CN，#195）。
const defaultLabels: FileTreePanelLabels = {
  title: MESSAGES.zh["panel.title"],
  search: MESSAGES.zh["tree.searchFilesPlaceholder"],
  newFile: MESSAGES.zh["tree.newFile"],
  newFolder: MESSAGES.zh["tree.newFolder"],
  refresh: MESSAGES.zh["tree.refresh"],
  collapseAll: MESSAGES.zh["tree.collapseAllAlt"],
  rename: MESSAGES.zh["tree.rename"],
  delete: MESSAGES.zh["status.deleted"],
  copyPath: MESSAGES.zh["tree.copyPath"],
  open: MESSAGES.zh["tree.open"],
  empty: MESSAGES.zh["tree.empty"],
  noResults: MESSAGES.zh["tree.noMatches"],
  loading: MESSAGES.zh["tree.loading"],
}

export {
  defaultLabels,
  type FileTreeCreateKind,
  type FileTreeMenuPrimitives,
  type FileTreeNode,
  type FileTreeNodeKind,
  type FileTreePanelLabels,
  type FileTreePanelProps,
  type FileTreePlatform,
  type FileTreeRoot,
  type FileTreeSelection,
  type FileTreeSelectionBox,
}
