import * as React from "react"

import { useManagedPlugins, useWorkbench } from "@vantaloom/workbench-kernel"
import { getLocale, t } from "@vantaloom/plugin-sdk/shared/i18n"
import { MESSAGES, NS } from "../../data/i18n"

export const PULL_REQUESTS_SERVICE = "pullRequests"

export type PrStatus = "open" | "draft" | "merged" | "closed"

export interface PrPerson {
  name: string
  /** agent 开的 / 修的（头像用品牌标），还是人。 */
  kind: "agent" | "human"
}

export interface PrCheck {
  name: string
  state: "pass" | "fail" | "running"
  /** 跑了多久（秒），跑完的才有。 */
  seconds?: number
}

export type PrFileStatus = "added" | "modified" | "deleted" | "renamed"

export interface PrFile {
  /** 相对仓库根，用 `/` 分隔。 */
  path: string
  status: PrFileStatus
  additions: number
  deletions: number
  /** 整份文件的统一 diff（一个大块，没改的段落由查看器折叠）；二进制没有。 */
  diff?: string
  binary?: boolean
}

/** agent 把改动分成的几部分：每部分一个标题、一段说明、涉及的文件。 */
export interface PrPart {
  id: string
  /** 一行；反引号里的是代码。 */
  title: string
  /** Markdown。 */
  body: string
  /** 这部分涉及的文件；diff 只含这部分的改动（同一个文件可以出现在好几部分里，各看各的那一段）。 */
  files: readonly PrFile[]
}

/** agent 审查时找到的问题。 */
export interface PrBug {
  id: string
  title: string
  path: string
  line: number
  /** attention 待处理 · fixed 已修复 · invalid 判为不是问题。 */
  state: "attention" | "fixed" | "invalid"
  /** 谁修的 / 谁判的。 */
  by?: string
}

export interface PrCommit {
  sha: string
  title: string
  author: PrPerson
  minutesAgo: number
}

export type PrReviewKind = "comment" | "approve" | "changes"

export interface PrComment {
  id: string
  author: PrPerson
  minutesAgo: number
  /** Markdown。 */
  body: string
  kind: PrReviewKind
}

export type PrMergeMethod = "squash" | "merge" | "rebase"

export type PrReviewState = "waiting" | "reviewing" | "done"

export interface PrReview {
  state: PrReviewState
  /** 审查用的会话：审查页「对话」那一面就是它。 */
  conversationId: string
  /** 从哪个会话的 Git 卡片里发起的。 */
  fromConversationId?: string
  /** 多少分钟前发起的。 */
  requestedMinutesAgo: number
  /** 审完的结论：批准 / 要改。 */
  verdict?: "approve" | "changes"
  /** 用的模型（以后由审查设置定）。 */
  model?: string
}

/** 审查顺手修的任务（Devin 的 Auto-fix）。 */
export interface PrAutoFix {
  title: string
  state: "running" | "done"
}

export interface PullRequest {
  number: number
  /** owner/name。 */
  repo: string
  url: string
  title: string
  status: PrStatus
  author: PrPerson
  /** 合进哪个分支。 */
  base: string
  /** 从哪个分支来。 */
  head: string
  additions: number
  deletions: number
  createdMinutesAgo: number
  mergedMinutesAgo?: number
  mergedBy?: string
  /** 合并出来的那个提交。 */
  mergeSha?: string
  /** 说明（Markdown）。 */
  body: string
  /** agent 对整个改动的分析（Markdown）；没分析过为空。 */
  analysis?: string
  parts: readonly PrPart[]
  files: readonly PrFile[]
  bugs: readonly PrBug[]
  /** 新的在前；第一个是当前头部。 */
  commits: readonly PrCommit[]
  comments: readonly PrComment[]
  checks: readonly PrCheck[]
  /** 标了「已看」的文件卡（`部分 id/路径`；没分部分的就是路径）。 */
  viewed: readonly string[]
  /** agent 的审查（没让 agent 审过的没有）。 */
  review?: PrReview
  reviewers: readonly PrPerson[]
  assignees: readonly PrPerson[]
  labels: readonly string[]
  autoFix?: PrAutoFix
}

export interface PullRequestsService {
  /** 任何东西变了就通知（useSyncExternalStore 用）。 */
  subscribe(listener: () => void): () => void
  /** 新的在前；同一份数据每次给同一个数组。 */
  list(): readonly PullRequest[]
  /** 没变时每次给同一个对象。 */
  get(number: number): PullRequest | undefined
  setViewed(number: number, key: string, viewed: boolean): void
  /** 发评论 / 批准 / 请求修改。 */
  review(number: number, body: string, kind: PrReviewKind): void
  updateBody(number: number, body: string): void
  merge(number: number, method: PrMergeMethod): void
  markReady(number: number): void
  close(number: number): void
  reopen(number: number): void
}

declare module "cordis" {
  interface Context {
    pullRequests: PullRequestsService
  }
}

function resolvePrText(key: keyof typeof MESSAGES.zh): string {
  const translated = t(NS, key)
  if (translated !== key) return translated
  return getLocale() === "en" ? MESSAGES.en[key] : MESSAGES.zh[key]
}

export const PR_STATUS_LABEL: Record<PrStatus, string> = {
  get open() {
    return resolvePrText("status.open")
  },
  get draft() {
    return resolvePrText("status.draft")
  },
  get merged() {
    return resolvePrText("status.merged")
  },
  get closed() {
    return resolvePrText("status.closed")
  },
}

export const REVIEW_STATE_LABEL: Record<PrReviewState, string> = {
  get waiting() {
    return resolvePrText("review.pending")
  },
  get reviewing() {
    return resolvePrText("review.reviewing")
  },
  get done() {
    return resolvePrText("review.done")
  },
}

/** 拉取请求审查页的路由（左轨「审查」）：带上审查会话，右侧卡片据此认出当前会话。 */
export function reviewRoute(pr: Pick<PullRequest, "number" | "review">): string {
  return `/reviews/${pr.number}${pr.review ? `/c/${encodeURIComponent(pr.review.conversationId)}` : ""}`
}

export const MERGE_METHOD_LABEL: Record<PrMergeMethod, string> = {
  get squash() {
    return resolvePrText("merge.squash")
  },
  get merge() {
    return resolvePrText("merge.merge")
  },
  get rebase() {
    return resolvePrText("merge.rebase")
  },
}

export function usePullRequests(): PullRequestsService {
  const ctx = useWorkbench()
  const plugins = useManagedPlugins()
  return React.useMemo(() => ctx.pullRequests, [ctx, plugins])
}

export function usePullRequestsValue<T>(select: (service: PullRequestsService) => T): T {
  const service = usePullRequests()
  const subscribe = React.useCallback((listener: () => void) => service.subscribe(listener), [service])
  const get = React.useCallback(() => select(service), [select, service])
  return React.useSyncExternalStore(subscribe, get, get)
}

export function usePullRequest(number: number | undefined): PullRequest | undefined {
  return usePullRequestsValue(
    React.useCallback(
      (service) => (number === undefined ? undefined : service.get(number)),
      [number]
    )
  )
}
