// 右侧卡片「文件」（builtin.companion-files）对插件开放的扩展点。
//
//   · 文件旁边标的「变更」从哪来：贡献列表 FILE_CHANGE_SOURCES，归工作区文件插件（plugins/workspace-files/extension-points.ts），
//     「改动」标签页也用它；
//   · 贡献列表 FILE_NODE_ACTIONS：文件 / 文件夹右键菜单（和行尾「…」菜单）里追加的动作。
//   · 插槽 FILES_SLOTS.toolbar：搜索框右边的按钮（显示设置、全部收起之后）。
//
// id 一律从这里引用——拼错的 id 不会报编译错误，只会让那个扩展静默失效。

import type * as React from "react"
import type { LabelText } from "@vantaloom/workbench-kernel"

import type { FileChange, WorkspaceRoot } from "../workspace-files/api"

/** 缝：文件面板整块。 */
export const FILES_PANEL_SEAM = "companion.panel.files"

export const FILE_NODE_ACTIONS = "companion.files.node-actions"

export const FILES_SLOTS = {
  /** 搜索框右边的按钮。context: FilesToolbarContext。 */
  toolbar: "companion.files.toolbar",
} as const

export interface FilesToolbarContext {
  conversationId: string | null
  root: WorkspaceRoot | undefined
}

export interface FileNodeActionContext {
  root: WorkspaceRoot
  /** 相对工作根的路径（根本身是 ""）。 */
  path: string
  name: string
  isFolder: boolean
  /** 这一项在当前来源里的变更（没有就 undefined）。 */
  change?: FileChange
  conversationId: string | null
}

export interface FileNodeActionEntry {
  id: string
  order?: number
  label: LabelText
  icon?: React.ComponentType<{ className?: string }>
  /** 只对某些项显示（不写 = 都显示）。 */
  when?: (target: FileNodeActionContext) => boolean
  run: (target: FileNodeActionContext) => void
}

export const FILES_EVENTS = {
  /** 在「文件」卡片里定位到这一项（打开卡片、展开上面的文件夹、选中它）。路径相对工作根，或带工作根的完整路径。 */
  reveal: "companion-files/reveal",
} as const

declare module "cordis" {
  interface Events {
    "companion-files/reveal"(path: string): void
  }
}
