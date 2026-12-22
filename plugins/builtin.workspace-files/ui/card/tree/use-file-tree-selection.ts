import * as React from "react"

import { findNodeInRoot, selectedNodes, useControlledArray, visibleNodeIds } from "./helpers"
import type {
  FileTreeNode,
  FileTreeRoot,
  FileTreeSelection,
  FileTreeSelectionBox,
} from "./types"

export interface UseFileTreeSelectionOptions {
  panelRef: React.RefObject<HTMLDivElement | null>
  roots: FileTreeRoot[]
  activeRoot: FileTreeRoot | undefined
  expandedSet: ReadonlySet<string>
  currentSearchValue: string
  activeNodeId?: string
  defaultActiveNodeId?: string
  selectedIds?: string[]
  defaultSelectedIds?: string[]
  allowMultiSelect: boolean
  allowBoxSelect: boolean
  onActiveNodeChange?: (node?: FileTreeNode) => void
  onSelectionChange?: (selection: FileTreeSelection) => void
}

export function useFileTreeSelection({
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
}: UseFileTreeSelectionOptions) {
  const boxPointerIdRef = React.useRef<number | undefined>(undefined)
  const boxBaseIdsRef = React.useRef<string[]>([])

  const [internalActiveNodeId, setInternalActiveNodeId] = React.useState(defaultActiveNodeId)
  const currentActiveNodeId = activeNodeId ?? internalActiveNodeId

  const [currentSelectedIds, setInternalSelectedIds] = useControlledArray(
    selectedIds,
    defaultSelectedIds,
    defaultActiveNodeId ? [defaultActiveNodeId] : []
  )

  const [selectionBox, setSelectionBox] = React.useState<FileTreeSelectionBox>()

  const selectedSet = React.useMemo(() => new Set(currentSelectedIds), [currentSelectedIds])
  const activeNode = findNodeInRoot(activeRoot, currentActiveNodeId)

  function setSelected(nextIds: string[]) {
    if (selectedIds === undefined) {
      setInternalSelectedIds(nextIds)
    }
    onSelectionChange?.({
      root: activeRoot,
      node: nextIds.at(-1) ? findNodeInRoot(activeRoot, nextIds.at(-1)) : undefined,
      nodes: selectedNodes(activeRoot, nextIds),
    })
  }

  function setActiveNode(node?: FileTreeNode) {
    if (activeNodeId === undefined) {
      setInternalActiveNodeId(node?.id)
    }
    onActiveNodeChange?.(node)
  }

  function selectNode(node: FileTreeNode, event?: React.MouseEvent) {
    if (node.disabled) return

    if (allowMultiSelect && event?.shiftKey && currentActiveNodeId && currentActiveNodeId !== node.id) {
      const orderedIds = visibleNodeIds(roots, expandedSet, currentSearchValue)
      const fromIndex = orderedIds.indexOf(currentActiveNodeId)
      const toIndex = orderedIds.indexOf(node.id)
      if (fromIndex >= 0 && toIndex >= 0) {
        const [start, end] = fromIndex <= toIndex ? [fromIndex, toIndex] : [toIndex, fromIndex]
        setActiveNode(node)
        setSelected(orderedIds.slice(start, end + 1))
        return
      }
    }

    const isMulti = allowMultiSelect && (event?.metaKey || event?.ctrlKey)
    const nextIds = isMulti
      ? selectedSet.has(node.id)
        ? currentSelectedIds.filter((id) => id !== node.id)
        : [...currentSelectedIds, node.id]
      : [node.id]

    setActiveNode(node)
    setSelected(nextIds)
  }

  function selectedActionNodes(node: FileTreeNode): FileTreeNode[] {
    if (selectedSet.has(node.id)) {
      const nodes = selectedNodes(activeRoot, currentSelectedIds)
      return nodes.length > 0 ? nodes : [node]
    }
    return [node]
  }

  function selectNodesInBox(box: FileTreeSelectionBox) {
    const panel = panelRef.current
    if (!panel || !activeRoot) return

    const left = Math.min(box.startX, box.currentX)
    const right = Math.max(box.startX, box.currentX)
    const top = Math.min(box.startY, box.currentY)
    const bottom = Math.max(box.startY, box.currentY)
    const ids = Array.from(panel.querySelectorAll<HTMLElement>("[data-file-tree-node-id]"))
      .filter((row) => {
        const rect = row.getBoundingClientRect()
        return rect.left < right && rect.right > left && rect.top < bottom && rect.bottom > top
      })
      .map((row) => row.dataset.fileTreeNodeId)
      .filter((id): id is string => Boolean(id))

    if (ids.length > 0) {
      setSelected(Array.from(new Set([...boxBaseIdsRef.current, ...ids])))
      const lastNode = findNodeInRoot(activeRoot, ids.at(-1))
      if (lastNode) setActiveNode(lastNode)
    }
  }

  function handleBoxPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement
    if (
      !allowBoxSelect ||
      !allowMultiSelect ||
      !event.ctrlKey ||
      event.button !== 0 ||
      target.closest("input, textarea, [data-file-tree-ignore-box]")
    ) {
      return
    }

    event.preventDefault()
    const panelRect = event.currentTarget.getBoundingClientRect()
    boxPointerIdRef.current = event.pointerId
    boxBaseIdsRef.current = currentSelectedIds
    event.currentTarget.setPointerCapture(event.pointerId)
    setSelectionBox({
      startX: event.clientX,
      startY: event.clientY,
      currentX: event.clientX,
      currentY: event.clientY,
      panelLeft: panelRect.left,
      panelTop: panelRect.top,
    })
  }

  function handleBoxPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    if (!selectionBox || boxPointerIdRef.current !== event.pointerId) return
    event.preventDefault()
    const nextBox = {
      ...selectionBox,
      currentX: event.clientX,
      currentY: event.clientY,
    }
    setSelectionBox(nextBox)
    selectNodesInBox(nextBox)
  }

  function handleBoxPointerUp(event: React.PointerEvent<HTMLDivElement>) {
    if (!selectionBox || boxPointerIdRef.current !== event.pointerId) return
    selectNodesInBox(selectionBox)
    setSelectionBox(undefined)
    boxBaseIdsRef.current = []
    boxPointerIdRef.current = undefined
  }

  function cancelSelectionBox() {
    setSelectionBox(undefined)
    boxBaseIdsRef.current = []
    boxPointerIdRef.current = undefined
  }

  return {
    currentActiveNodeId,
    currentSelectedIds,
    selectedSet,
    activeNode,
    selectionBox,
    setSelected,
    setActiveNode,
    selectNode,
    selectedActionNodes,
    handleBoxPointerDown,
    handleBoxPointerMove,
    handleBoxPointerUp,
    cancelSelectionBox,
  }
}
