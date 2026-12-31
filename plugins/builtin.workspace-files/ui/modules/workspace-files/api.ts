// 工作区文件服务 `workspaceFiles`（core.workspace-files 提供）的契约、钩子与类型。右侧「文件」卡片、文件标签页、
// 「改动」标签页都从这里取数据。
//
// 契约跟着后端 A3（docs/research/v3-backend-prep-2026-12/round-3/03-panel-contracts.md「Files / Git」）起名：
// 工作根（roots）、一次一层的目录列表（list）、读文件（read，可以指定版本）、文件的版本（versions，Git 历史）、
// Git 改动（gitChanges）、改名 / 新建 / 删除 / 移动。今天是同步的仿真实现（mock-service.ts），接真后端时换一个
// 提供同名服务的插件（读取与命令改成 Promise、列表带版本号）。

import * as React from "react"

import { useManagedPlugins, useWorkbench } from "@vantaloom/workbench-kernel"

export const WORKSPACE_FILES_SERVICE = "workspaceFiles"

/** 会话 / 工程允许访问的一个工作根。 */
export interface WorkspaceRoot {
  id: string
  /** 显示名（文件夹名）。 */
  name: string
  /** 完整路径（只用来显示和复制，不当访问授权）。 */
  displayPath: string
  /** 在哪台机器上（不是本机时显示）。 */
  machine?: string
  /** 机器名称（不是本机时可选附带展示名）。 */
  machineName?: string
  /** 会话的草稿区（智能体永远可用的 scratchpad）：不是用户选的文件夹，输入框的文件夹芯片里不出现。 */
  scratchpad?: boolean
  /** L88：本会话智能体自己的原生草稿区 / 产物目录（如 Antigravity · brain、Claude Code · scratchpad）：侧边文件栏与文件引用包含，输入框文件夹芯片不出现。 */
  agentNative?: boolean
  /** L88：只读根（如官方订阅下属于智能体自己的目录，禁止文件树新建 / 改名 / 删除）。 */
  readOnly?: boolean
}

export interface FileEntry {
  name: string
  /** 相对工作根，用 `/` 分隔。 */
  path: string
  kind: "file" | "folder"
}

export type FileChangeStatus = "added" | "modified" | "deleted" | "renamed"

export interface FileChange {
  /** 相对工作根，用 `/` 分隔。 */
  path: string
  status: FileChangeStatus
  additions?: number
  deletions?: number
  /** 改名前的路径。 */
  oldPath?: string
}

/** 「未提交」= 工作区 + 暂存区相对 HEAD；「branch」= 当前分支相对它的主分支（合并基点）。 */
export type GitChangeScope = "uncommitted" | "branch"

/** 文件的一个版本。 */
export interface FileVersion {
  /** 版本 id：WORKING_VERSION = 工作区里现在的样子（含没提交的改动）；commit 是提交号；history 由来源自己定。 */
  id: string
  /** history：会话里智能体改动前 / 后的快照（FILE_VERSION_SOURCES 登记的来源给的）。 */
  kind: "working" | "commit" | "history"
  /** kind = history 时是哪个来源（FILE_VERSION_SOURCES 的 id）。 */
  sourceId?: string
  /** 这个版本的时间（epoch 毫秒）：工作区 = 文件最后修改的时间，提交 = 提交时间。 */
  at: number
  /** 提交说明的第一行（工作区：「没提交的改动」或「和最新提交一样」）。 */
  message: string
  author?: string
  /** 短提交号（工作区没有）。 */
  shortId?: string
}

export const WORKING_VERSION = "working"

export type FileContentKind = "text" | "image" | "binary"

/** 读到的一个版本的内容。 */
export interface FileContent {
  path: string
  versionId: string
  kind: FileContentKind
  /** 文字内容（kind = text）。 */
  text?: string
  /** 可直接预览的图片或视频地址。视频保留 binary 类型并携带 video/* MIME。 */
  url?: string
  /** 字节数。 */
  size: number
  mime?: string
}

/** 一个文件的改动（fileDiff 给的）。 */
export interface FileDiff {
  /** 二进制文件：没有逐行差异。 */
  binary: boolean
  /** 统一 diff 文本（和 git diff 的一样；接真后端时就是它）。没有文字改动时是 ""。 */
  diff: string
}

export interface FileDiffOptions {
  /** 不看空白改动（git diff -w）。 */
  ignoreWhitespace?: boolean
}

export type WorkspaceLoadStatus = "loading" | "ready" | "missing" | "error"

export interface WorkspaceFilesService {
  /** 任何东西变了就通知（useSyncExternalStore 用）。 */
  subscribe(listener: () => void): () => void
  /** 这个会话能看的工作根（没有会话时给工程的）。 */
  roots(conversationId: string | null): readonly WorkspaceRoot[]
  /** 首次打开会话、异步根列表尚未返回时等待拉取完成并返回工作根（文件引用与行内图片首帧解析用）。 */
  ensureRoots?(conversationId: string | null): Promise<readonly WorkspaceRoot[]>
  /** 同步选中的文件夹，并从会话宿主获取草稿区和智能体目录。未选文件夹时也要传宿主。 */
  syncConversationRoots?(conversationId: string, folderUris: readonly string[], ownerNodeId?: string): void
  /** 所有已绑定会话工作区根及其 Git 脏状态的聚合签名（驱动 git-repos 自动重扫与状态刷新）。 */
  allBoundRootsSignature?(): string
  /** 一层目录（dir 相对工作根，"" = 根）；没有这个目录给 undefined。 */
  list(rootId: string, dir: string): readonly FileEntry[] | undefined
  /** 按名字在整棵目录索引里找文件 / 文件夹（输入框「@」补全用）：名字完全相同 > 开头 > 包含 > 路径包含。 */
  search(rootId: string, query: string, limit?: number): Promise<readonly FileEntry[]>
  /** 读一个版本（不给 = 工作区）；没有这个文件 / 这个版本给 undefined。同一个版本每次给同一个对象。 */
  read(rootId: string, path: string, versionId?: string): FileContent | undefined
  /** 将编辑后的 UTF-8 文本写回工作区文件（原子覆盖 WORKING_VERSION 并刷新差异状态）。 */
  write(rootId: string, path: string, text: string): Promise<void>
  /** 这个文件的版本，新的在前；工作区里有它时第一项是工作区。 */
  versions(rootId: string, path: string): readonly FileVersion[]
  /** 一个文件在这个 Git 范围里的改动；这个范围里没有它给 undefined。 */
  fileDiff(rootId: string, path: string, scope: GitChangeScope, options?: FileDiffOptions): FileDiff | undefined
  /** 工作区的 Git 改动。 */
  gitChanges(rootId: string, scope: GitChangeScope): readonly FileChange[]
  /** 是否正在首次拉取工作区根目录列表。 */
  isBootstrapping?(): boolean
  /** 指定目录是否仍在首次加载中。 */
  isDirLoading?(rootId: string, dir: string): boolean
  /** 指定文件的版本历史加载状态。 */
  /** 返回对应读取操作缓存的错误，随重试成功清除。 */
  directoryError?(rootId: string, dir: string): string | undefined
  fileError?(rootId: string, path: string, versionId?: string): string | undefined
  diffError?(rootId: string, path: string, scope: GitChangeScope): string | undefined
  versionsStatus?(rootId: string, path: string): WorkspaceLoadStatus
  /** 指定文件版本内容的加载状态（避免异步返回前误闪「读不到这个版本」或断连误判为「不存在」）。 */
  contentStatus?(rootId: string, path: string, versionId?: string): WorkspaceLoadStatus
  /** 指定文件 Diff 的加载状态（避免异步返回前误闪「没有文字改动」或断连误判为「不存在」）。 */
  diffStatus?(rootId: string, path: string, scope: GitChangeScope, options?: FileDiffOptions): WorkspaceLoadStatus
  /** 工作区 Git 改动列表是否仍在首次加载中。 */
  isGitChangesLoading?(rootId: string, scope: GitChangeScope): boolean
  createFile(rootId: string, dir: string, name: string): void
  createFolder(rootId: string, dir: string, name: string): void
  rename(rootId: string, path: string, newName: string): void
  remove(rootId: string, paths: readonly string[]): void
  /** 把这些项移到 targetDir 下面。 */
  move(rootId: string, paths: readonly string[], targetDir: string): void
}

declare module "cordis" {
  interface Context {
    workspaceFiles: WorkspaceFilesService
  }
}

// Cordis 每次取服务（ctx.xxx）都包一层新的代理，取方法也是（createTraceable）：直接拿来放进 useMemo / useEffect 的
// 依赖，每次渲染都算「变了」——2026-12-01 的「改动」标签就这样死循环过（Maximum update depth exceeded）。按 ctx 记住一份，
// subscribe 也包一次。服务换了提供者时，inject 了它的插件会被 Cordis 回卷重挂，记住的这份跟着换。
export function useWorkspaceFiles(): WorkspaceFilesService {
  const ctx = useWorkbench()
  const plugins = useManagedPlugins()
  return React.useMemo(() => ctx.workspaceFiles, [ctx, plugins])
}

/** 订阅服务，返回 select 的结果（select 要么返回服务给的同一个对象，要么返回原始值，别每次新建）。 */
export function useWorkspaceFilesValue<T>(select: (service: WorkspaceFilesService) => T): T {
  const service = useWorkspaceFiles()
  const subscribe = React.useCallback((listener: () => void) => service.subscribe(listener), [service])
  const get = React.useCallback(() => select(service), [select, service])
  return React.useSyncExternalStore(subscribe, get, get)
}

/** 文件 / 文件夹图标（工作台里列文件的地方都用这一套）。 */
export { FileTypeIcon, FolderTypeIcon, fileTypeIcon } from "@vantaloom/plugin-sdk/shared/file-icons"
