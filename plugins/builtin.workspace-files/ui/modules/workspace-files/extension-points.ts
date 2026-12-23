// 工作区文件（core.workspace-files）对插件开放的扩展点。
//
//   · 贡献列表 FILE_CHANGE_SOURCES：「变更」从哪来。内置四种（未提交 / 相对主分支 / 上一轮 / 整个会话）；
//     Git 插件、外部 agent（ACP）插件可以登记自己的来源（比如「这个 agent 本轮的改动」）。
//     右侧「文件」卡片按它标文件旁边的变更，「改动」标签页按它列文件、看逐行差异——登记一次两处都有。
//
// id 一律从这里引用——拼错的 id 不会报编译错误，只会让那个扩展静默失效。

import type * as React from "react"
import type { LabelText } from "@vantaloom/workbench-kernel"

import type { FileChange, FileContent, FileDiff, FileVersion, WorkspaceRoot } from "./api"

export const FILE_CHANGE_SOURCES = "workspace.change-sources"

/**
 * 贡献列表 FILE_VERSION_SOURCES：文件标签的版本下拉里，除了工作区与 Git 提交以外的版本从哪来（比如会话文件夹插件的文件历史：
 * 智能体每次改这个文件之前 / 之后的样子）。版本 kind 为 "history"、sourceId 为来源 id。
 */
export const FILE_VERSION_SOURCES = "workspace.version-sources"

export interface FileVersionArgs {
  /** 文件标签所在的会话。 */
  conversationId: string
  root: WorkspaceRoot
  /** 相对工作根、用 `/` 分隔。 */
  path: string
}

export interface FileVersionSourceEntry {
  id: string
  /** 这个文件的版本（新的在前）；没有就给空数组。 */
  listVersions: (args: FileVersionArgs) => Promise<FileVersion[]>
  /** 读一个版本的内容。 */
  readVersion: (args: FileVersionArgs, version: FileVersion) => Promise<FileContent>
}

export interface FileChangeSourceArgs {
  /** 主画布上当前的会话（没有会话路由时为 null）。 */
  conversationId: string | null
  root: WorkspaceRoot
}

export interface FileDiffArgs extends FileChangeSourceArgs {
  /** 相对工作根、用 `/` 分隔。 */
  path: string
  /** 不看空白改动。 */
  ignoreWhitespace: boolean
}

export interface FileChangeSourceEntry {
  /** 同 id 后登记的取代先登记的。 */
  id: string
  order?: number
  /** 菜单里的叫法。 */
  label: LabelText
  /** 菜单里这一项前面的图标。 */
  icon?: React.ComponentType<{ className?: string }>
  /** 一句说明（菜单里悬停时的提示；菜单里不放副标题）。 */
  description?: LabelText
  /**
   * 取变更的钩子（React hook：在一个按来源 id 挂载的组件里调，换来源时整个重挂，钩子顺序不会乱）。
   * 路径相对工作根，用 `/` 分隔。
   */
  useChanges: (args: FileChangeSourceArgs) => readonly FileChange[]
  /** 变更列表是否仍在异步首次拉取中。 */
  useIsChangesLoading?: (args: FileChangeSourceArgs) => boolean
  /**
   * 取一个文件在这个来源里的逐行差异（同样是钩子；「改动」标签页里一个展开的文件一个组件）。
   * 不给 = 这个来源只有文件清单、看不了逐行差异。返回 undefined = 这个来源里没有它的改动。
   */
  useFileDiff?: (args: FileDiffArgs) => FileDiff | undefined
  /** 指定文件的逐行差异是否仍在异步拉取中。 */
  useIsDiffLoading?: (args: FileDiffArgs) => boolean
}
