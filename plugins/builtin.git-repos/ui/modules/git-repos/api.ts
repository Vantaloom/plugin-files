// Git 数据服务的契约（Cordis 服务 `gitRepos`）。右侧「Git」卡片只从这里取数据。
//
// 对齐 release 版 IDE 窗口里 Git 套件用的那批**读**接口（apps/vantaloom/features/git/core/backend/api-paths.ts）：
//   GET /v1/git/repos（按会话的工作文件夹、在会话所在的机器上扫仓库）· snapshot · log · commit/{hash} ·
//   commit/{hash}/diff · working-diff。跨机经 /v1/remote/<机器>/git/*，前端只差作用域里的会话 id。
// **没有写接口**：卡片上能「做」的事一律变成 Git token 放进对话框（`@git:"仓库 · 东西"`），由 agent 去做
// （2026-12-02 用户定：agent 是原生的操作环境，能让 agent 做的就让 agent 做）。
//
// 今天是仿真实现（mock-service.ts + mock-data.ts）。设计与后端计划：docs/research/v3-git-2026-12/README.md。

import * as React from "react"

import { useManagedPlugins, useWorkbench } from "@vantaloom/workbench-kernel"

export { GIT_OPERATION_LABEL, GIT_STATUS_LETTER } from "../../repos/labels"

export const GIT_REPOS_SERVICE = "gitRepos"

export interface GitPerson {
  name: string
  email: string
  /** agent 提交的（头像用品牌色），还是人。 */
  kind?: "agent" | "human"
}

/** 远程仓库（托管在哪、叫什么）。 */
export interface GitRemote {
  /** 远程名（origin）。 */
  name: string
  /** 托管平台的名字（GitHub / GitLab / Gitee / 自建）：界面上说「推送到 GitHub」。 */
  host: string
  /** owner/name。和拉取请求服务里的 repo 对得上。 */
  slug: string
  url: string
}

/** 扫出来的一个仓库。 */
export interface GitRepo {
  id: string
  /** 仓库文件夹名。 */
  name: string
  /** 完整路径（显示与复制用，不当访问授权）。 */
  path: string
  /** 在哪个工作文件夹里（文件夹名）。 */
  folder: string
  /** 相对那个工作文件夹的位置："" = 文件夹本身就是仓库；否则是嵌在里面的仓库。 */
  relative: string
  remote?: GitRemote
  /** 这个仓库就是会话的哪个工作根（workspaceFiles 的 root id）：右侧「改动」标签看的就是它没提交的改动。 */
  workspaceRoot?: string
}

/** 一次扫描的结果（扫的是会话的全部工作文件夹，含嵌在里面的仓库）。 */
export type GitScan =
  | { state: "scanning" }
  | {
      state: "ready"
      repos: readonly GitRepo[]
      /** 扫过、但不是仓库的工作文件夹（列表底下说一句，免得以为漏了）。 */
      plainFolders: readonly string[]
      scannedAt: number
    }
  /** 那台机器上没装 git。 */
  | { state: "no-git" }
  | { state: "failed"; message: string }

export type GitFileStatus = "added" | "modified" | "deleted" | "renamed"

export interface GitFileChange {
  /** 相对仓库根，用 `/` 分隔。 */
  path: string
  status: GitFileStatus
  additions: number
  deletions: number
  oldPath?: string
  binary?: boolean
}

export interface GitRef {
  kind: "branch" | "remote" | "tag"
  /** 分支名 / origin/分支名 / 标签名。 */
  name: string
  /** 当前检出的分支。 */
  current?: boolean
}

export interface GitCommit {
  hash: string
  shortHash: string
  /** [0] 是第一父（主线）。 */
  parents: readonly string[]
  author: GitPerson
  /** epoch 毫秒。 */
  at: number
  subject: string
  /** 说明的其余部分（没有为空串）。 */
  body: string
  /** 指着这个提交的分支 / 远程分支 / 标签。 */
  refs: readonly GitRef[]
}

export interface GitCommitDetail {
  commit: GitCommit
  files: readonly GitFileChange[]
}

/** 进行到一半的多步操作（合并 / 变基……）。 */
export interface GitOperation {
  kind: "merge" | "rebase" | "cherry-pick" | "revert"
  /** 还有冲突的文件。 */
  conflicts: readonly string[]
}

/** 仓库现在的样子（release 版的 snapshot 里卡片要用的那几样）。 */
export interface GitStatus {
  /** 当前分支；没在任何分支上（detached HEAD）为空。 */
  branch?: string
  /** HEAD 指着的提交。 */
  head: string
  /** 没在分支上时，HEAD 那里有没有标签（「停在 v1.2.0」比「停在 3f9c2a1」好懂）。 */
  headTag?: string
  /** 当前分支跟着的远程分支（origin/xxx）；没推送过为空。 */
  upstream?: string
  /** 比远程多几个提交（还没推送）。 */
  ahead: number
  /** 远程比这里多几个提交（还没拉下来）。 */
  behind: number
  /** 还没推送的那些提交（历史里标 ↑）。 */
  unpushed: readonly string[]
  /** 远程上有、这里还没拉下来的那些提交（历史里标 ↓）。 */
  incoming: readonly string[]
  /** 主分支（main / master）。 */
  defaultBranch: string
  /** 当前分支是从哪个分支分出来的（主分支本身为空）。 */
  base?: string
  /** 还没提交的改动（工作区 + 暂存区相对 HEAD；卡片上不分暂存不暂存）。 */
  changes: readonly GitFileChange[]
  operation?: GitOperation
}

export interface GitBranch {
  name: string
  current: boolean
  upstream?: string
  ahead: number
  behind: number
  /** 顶端提交。 */
  tip: string
  at: number
  /** 只在远程上有（本地没有这个分支）。 */
  remoteOnly?: boolean
}

export interface GitLogProgress {
  readonly loading: boolean
  readonly loaded: number
  readonly total: number
  readonly error?: string
}

export interface GitReposService {
  /** 任何东西变了就通知（useSyncExternalStore 用）。 */
  subscribe(listener: () => void): () => void
  /** 这个会话的工作文件夹里扫出来的仓库（在会话所在的机器上扫；第一次问时开始扫）。同一份结果每次给同一个对象。 */
  scan(conversationId: string): GitScan
  /** 重新扫一遍（新建 / clone 了仓库之后）。 */
  rescan(conversationId: string): void
  status(repoId: string): GitStatus | undefined
  /** 仓库状态是否正在首次拉取中。 */
  isStatusLoading?(repoId: string): boolean
  /** 提交历史：拓扑序（子在前），含所有分支与远程分支；同一份数据每次给同一个数组。 */
  log(repoId: string): readonly GitCommit[]
  /** 提交历史流式分页拉取的真实进度（loaded / total）。 */
  logProgress?(repoId: string): GitLogProgress
  branches(repoId: string): readonly GitBranch[]
  isBranchesLoading?(repoId: string): boolean
  commit(repoId: string, hash: string): GitCommitDetail | undefined
  isCommitLoading?(repoId: string, hash: string): boolean
  /** 一个提交里一个文件的统一 diff（和 git show 的一样）；二进制 / 没有给 undefined。 */
  commitDiff(repoId: string, hash: string, path: string): string | undefined
  isCommitDiffLoading?(repoId: string, hash: string, path: string): boolean
  /** 一个还没提交的文件的统一 diff。 */
  workingDiff(repoId: string, path: string): string | undefined
  isWorkingDiffLoading?(repoId: string, path: string): boolean
}

declare module "cordis" {
  interface Context {
    gitRepos: GitReposService
  }
}

// 服务按 ctx 记住一份、subscribe 包一次（Cordis 每次取服务都是新代理，见 workspace-files/api.ts 同名说明）。
export function useGitRepos(): GitReposService {
  const ctx = useWorkbench()
  const plugins = useManagedPlugins()
  return React.useMemo(() => ctx.gitRepos, [ctx, plugins])
}

/** 订阅服务，返回 select 的结果（select 要么返回服务给的同一个对象，要么返回原始值，别每次新建）。 */
export function useGitValue<T>(select: (service: GitReposService) => T): T {
  const service = useGitRepos()
  const subscribe = React.useCallback((listener: () => void) => service.subscribe(listener), [service])
  const get = React.useCallback(() => select(service), [select, service])
  return React.useSyncExternalStore(subscribe, get, get)
}
