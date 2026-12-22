import {
  CopyIcon,
  FileIcon,
  FilePlusIcon,
  FolderPlusIcon,
  PencilIcon,
  Trash2Icon,
} from "lucide-react"
import * as React from "react"

import { nodeIsFolder } from "./helpers"
import type {
  FileTreeCreateKind,
  FileTreeMenuPrimitives,
  FileTreeNode,
  FileTreePanelLabels,
  FileTreeRoot,
} from "./types"

export interface NodeMenuEntriesProps {
  node: FileTreeNode
  root: FileTreeRoot
  labels: FileTreePanelLabels
  menu: FileTreeMenuPrimitives
  allowCreateFile: boolean
  allowCreateFolder: boolean
  allowRename: boolean
  allowDelete: boolean
  onOpen: (node: FileTreeNode) => void
  onRename: (node: FileTreeNode) => void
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
}

/**
 * Shared node menu entries rendered identically inside right-click `ContextMenu`
 * and inline `"..."` `DropdownMenu` via parameterized Radix menu primitives.
 */
export function nodeMenuEntries({
  node,
  root,
  labels,
  menu,
  allowCreateFile,
  allowCreateFolder,
  allowRename,
  allowDelete,
  onOpen,
  onRename,
  onDelete,
  onCopyPath,
  onRequestCreate,
  renderNodeMenuExtras,
}: NodeMenuEntriesProps): React.ReactNode {
  const { Item, Separator } = menu
  const isFolder = nodeIsFolder(node)
  const canCreateHere = isFolder && !node.readonly
  const parts: React.ReactNode[] = []

  if (!isFolder) {
    parts.push(
      React.createElement(
        Item,
        { key: "open", onSelect: () => onOpen(node) },
        React.createElement(FileIcon, null),
        labels.open
      ),
      React.createElement(Separator, { key: "sep-open" })
    )
  }

  if (canCreateHere && (allowCreateFile || allowCreateFolder)) {
    if (allowCreateFile) {
      parts.push(
        React.createElement(
          Item,
          { key: "new-file", onSelect: () => onRequestCreate(node, root, "file") },
          React.createElement(FilePlusIcon, null),
          labels.newFile
        )
      )
    }
    if (allowCreateFolder) {
      parts.push(
        React.createElement(
          Item,
          { key: "new-folder", onSelect: () => onRequestCreate(node, root, "folder") },
          React.createElement(FolderPlusIcon, null),
          labels.newFolder
        )
      )
    }
    parts.push(React.createElement(Separator, { key: "sep-create" }))
  }

  parts.push(
    React.createElement(
      Item,
      { key: "copy-path", onSelect: () => onCopyPath(node) },
      React.createElement(CopyIcon, null),
      labels.copyPath
    )
  )

  if (allowRename && !node.readonly) {
    parts.push(
      React.createElement(
        Item,
        { key: "rename", onSelect: () => onRename(node) },
        React.createElement(PencilIcon, null),
        labels.rename
      )
    )
  }

  const extras = renderNodeMenuExtras?.(node, root, menu)
  if (extras) {
    parts.push(React.createElement(React.Fragment, { key: "extras" }, extras))
  }

  if (allowDelete && !node.readonly) {
    parts.push(
      React.createElement(Separator, { key: "sep-delete" }),
      React.createElement(
        Item,
        { key: "delete", variant: "destructive", onSelect: () => onDelete(node) },
        React.createElement(Trash2Icon, null),
        labels.delete
      )
    )
  }

  return React.createElement(React.Fragment, null, ...parts)
}
