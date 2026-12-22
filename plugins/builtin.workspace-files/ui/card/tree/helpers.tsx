// 从 packages/ui/src/patterns/file-tree-panel/helpers.tsx 搬来（旧版文件浏览器）；图标换成工作台的彩色文件 / 文件夹图标。

import { FileTypeIcon, FolderTypeIcon } from "@vantaloom/plugin-sdk/shared/file-icons"
import * as React from "react"

import type {
  FileTreeNode,
  FileTreeRoot,
} from "./types"

function cloneRoots(roots: FileTreeRoot[]) {
  return roots.map((root) => ({
    ...root,
    children: cloneNodes(root.children),
  }))
}

function cloneNodes(nodes: FileTreeNode[]): FileTreeNode[] {
  return nodes.map((node) => ({
    ...node,
    children: node.children ? cloneNodes(node.children) : undefined,
  }))
}

function nodeIsFolder(node: FileTreeNode) {
  return node.kind === "folder" || Boolean(node.children) || Boolean(node.hasChildren)
}

function textSearchValue(node: FileTreeNode) {
  return `${node.name} ${node.path}`.toLowerCase()
}

function findRoot(roots: FileTreeRoot[], rootId?: string) {
  return roots.find((root) => root.id === rootId) ?? roots[0]
}

function findNodeInRoot(root: FileTreeRoot | undefined, nodeId?: string) {
  if (!root || !nodeId) {
    return undefined
  }

  return findNode(root.children, nodeId)
}

function findNode(nodes: FileTreeNode[], nodeId: string): FileTreeNode | undefined {
  for (const node of nodes) {
    if (node.id === nodeId) {
      return node
    }
    const nested = node.children ? findNode(node.children, nodeId) : undefined
    if (nested) {
      return nested
    }
  }

  return undefined
}

function selectedNodes(root: FileTreeRoot | undefined, ids: string[]) {
  if (!root) {
    return []
  }

  return ids
    .map((id) => findNode(root.children, id))
    .filter((node): node is FileTreeNode => Boolean(node))
}

function parentPath(path: string) {
  const normalized = path.replace(/[\\/]+$/, "")
  const separator = normalized.includes("\\") ? "\\" : "/"
  const index = normalized.lastIndexOf(separator)
  if (index <= 0) {
    return normalized
  }

  return normalized.slice(0, index)
}

function joinPath(parent: string, name: string) {
  const separator = parent.includes("\\") ? "\\" : "/"
  if (parent.endsWith("\\") || parent.endsWith("/")) {
    return `${parent}${name}`
  }

  return `${parent}${separator}${name}`
}

function updateNode(
  nodes: FileTreeNode[],
  nodeId: string,
  updater: (node: FileTreeNode) => FileTreeNode
): FileTreeNode[] {
  return nodes.map((node) => {
    if (node.id === nodeId) {
      return updater(node)
    }

    if (node.children) {
      return {
        ...node,
        children: updateNode(node.children, nodeId, updater),
      }
    }

    return node
  })
}

function removeNodes(nodes: FileTreeNode[], ids: Set<string>): FileTreeNode[] {
  return nodes
    .filter((node) => !ids.has(node.id))
    .map((node) => ({
      ...node,
      children: node.children ? removeNodes(node.children, ids) : undefined,
    }))
}

function insertChild(
  nodes: FileTreeNode[],
  parentId: string,
  child: FileTreeNode
): FileTreeNode[] {
  return updateNode(nodes, parentId, (node) => ({
    ...node,
    children: [child, ...(node.children ?? [])],
    hasChildren: true,
  }))
}

function useControlledArray(
  controlled: string[] | undefined,
  defaultValue: string[] | undefined,
  fallback: string[]
) {
  const [internal, setInternal] = React.useState<string[]>(defaultValue ?? fallback)
  return [controlled ?? internal, setInternal] as const
}

function iconForNode(node: FileTreeNode, open: boolean) {
  return nodeIsFolder(node) ? (
    <FolderTypeIcon name={node.name} open={open} />
  ) : (
    <FileTypeIcon name={node.name} />
  )
}

function branchMatches(node: FileTreeNode, search: string): boolean {
  if (!search) {
    return true
  }

  if (textSearchValue(node).includes(search)) {
    return true
  }

  return Boolean(node.children?.some((child) => branchMatches(child, search)))
}

/**
 * 屏幕上从上到下能看到的节点 id（和 RootBranch / FileTreeRow 的显示规则一致：根展开或在搜索时列出子级；搜索时
 * 只留匹配的分支；文件夹展开或在搜索时列出子级）。Shift 区间选择按它算——长目录按块渲染，页面上不一定画着每一行。
 */
function visibleNodeIds(roots: FileTreeRoot[], expanded: ReadonlySet<string>, searchValue: string): string[] {
  const search = searchValue.trim().toLowerCase()
  const hasSearch = search.length > 0
  const out: string[] = []
  const walk = (nodes: FileTreeNode[]) => {
    for (const node of nodes) {
      const children = node.children ?? []
      const visible = hasSearch ? children.filter((child) => branchMatches(child, search)) : children
      if (hasSearch && !textSearchValue(node).includes(search) && visible.length === 0) continue
      out.push(node.id)
      if ((expanded.has(node.id) || hasSearch) && visible.length > 0) walk(visible)
    }
  }
  for (const root of roots) {
    if (!expanded.has(root.id) && !hasSearch) continue
    walk(hasSearch ? root.children.filter((node) => branchMatches(node, search)) : root.children)
  }
  return out
}

export {
  visibleNodeIds,
  branchMatches,
  cloneNodes,
  cloneRoots,
  findNode,
  findNodeInRoot,
  findRoot,
  iconForNode,
  insertChild,
  joinPath,
  nodeIsFolder,
  parentPath,
  removeNodes,
  selectedNodes,
  textSearchValue,
  updateNode,
  useControlledArray,
}
