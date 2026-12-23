// 内置的四种变更来源（贡献列表 FILE_CHANGE_SOURCES）：
//   · 未提交 / 相对主分支：问工作区文件服务（Git）；
//   · 上一轮 / 整个会话：从这个对话的编辑事件里算（每次编辑带着文件与增减行数）——接真后端以后照样成立。
//     逐行差异用编辑事件带的 diff；事件没带（仿真数据就没带）就看这个文件最近一次改了什么（两个最新版本比一比）。

import * as React from "react"
import { GitBranchIcon, GitCommitHorizontalIcon, MessageSquareDotIcon, MessagesSquareIcon } from "lucide-react"

import { useConversationEvents } from "@vantaloom/plugin-sdk/plugins/conversation-data/api"
import type { AgentConversationFlowEvent } from "@vantaloom/plugin-sdk/plugins/conversation-flow/api"
import { t } from "@vantaloom/plugin-sdk/shared/i18n"
import { diffLines, toUnifiedDiff } from "../line-diff"

import { type FileChange, type FileDiff, useWorkspaceFiles, useWorkspaceFilesValue, type WorkspaceRoot } from "../modules/workspace-files/api"
import type { FileChangeSourceArgs, FileChangeSourceEntry, FileDiffArgs } from "../modules/workspace-files/extension-points"
import { NS } from "./i18n"

const EMPTY_CHANGES: readonly FileChange[] = []

/** 事件里的文件路径 → 相对工作根、用 `/` 分隔。 */
function relativePath(path: string, root: WorkspaceRoot): string {
  const unix = path.replace(/\\/g, "/").replace(/^\.\//, "")
  const base = root.displayPath.replace(/\\/g, "/").replace(/\/$/, "")
  return unix.toLowerCase().startsWith(`${base.toLowerCase()}/`) ? unix.slice(base.length + 1) : unix
}

/** 改了文件的事件：编辑工具的行，和文件历史比出改了文件的命令（文件带 mutationId）。 */
function editedFiles(event: AgentConversationFlowEvent) {
  if (event.kind === "change") return event.files ?? []
  return (event.files ?? []).filter((file) => file.mutationId)
}

/** 文件历史里一次改动的种类 → 变更状态；同一个文件先建后改仍算新建，最后删掉就算删除。 */
function nextStatus(prev: FileChange["status"] | undefined, kind: string | undefined): FileChange["status"] {
  if (kind === "deleted") return "deleted"
  if (prev === "added" || kind === "created") return "added"
  return "modified"
}

/** 一串编辑事件 → 按文件合计的变更。 */
function changesFromEdits(events: readonly AgentConversationFlowEvent[], root: WorkspaceRoot): FileChange[] {
  const byPath = new Map<string, FileChange>()
  for (const event of events) {
    for (const file of editedFiles(event)) {
      const path = relativePath(file.path ?? file.name, root)
      const prev = byPath.get(path)
      byPath.set(path, {
        path,
        status: nextStatus(prev?.status, file.kind),
        additions: (prev?.additions ?? 0) + (file.additions ?? 0),
        deletions: (prev?.deletions ?? 0) + (file.deletions ?? 0),
      })
    }
  }
  return [...byPath.values()]
}

/** 最后一轮从哪开始：最后一条用户消息，或叫醒它的来信。 */
function lastRoundStart(events: readonly AgentConversationFlowEvent[]): number {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!
    if (event.kind === "user" || (event.kind === "system-note" && event.wakeAnchor)) return i
  }
  return 0
}

function editsInRange(events: readonly AgentConversationFlowEvent[], range: "lastRound" | "session") {
  return range === "lastRound" ? events.slice(lastRoundStart(events)) : events
}

function useGit(scope: "uncommitted" | "branch") {
  return ({ root }: FileChangeSourceArgs) =>
    // eslint-disable-next-line react-hooks/rules-of-hooks -- 这本身就是钩子（来源的 useChanges）
    useWorkspaceFilesValue(React.useCallback((service) => service.gitChanges(root.id, scope), [root.id]))
}

function useGitLoading(scope: "uncommitted" | "branch") {
  return ({ root }: FileChangeSourceArgs) =>
    // eslint-disable-next-line react-hooks/rules-of-hooks -- 来源的 useIsChangesLoading
    useWorkspaceFilesValue(React.useCallback((service) => service.isGitChangesLoading?.(root.id, scope) ?? false, [root.id]))
}

function useGitDiff(scope: "uncommitted" | "branch") {
  return ({ root, path, ignoreWhitespace }: FileDiffArgs) =>
    // eslint-disable-next-line react-hooks/rules-of-hooks -- 这本身就是钩子（来源的 useFileDiff）
    useWorkspaceFilesValue(
      // eslint-disable-next-line react-hooks/rules-of-hooks
      React.useCallback((service) => service.fileDiff(root.id, path, scope, { ignoreWhitespace }), [root.id, path, ignoreWhitespace])
    )
}

function useGitDiffLoading(scope: "uncommitted" | "branch") {
  return ({ root, path, ignoreWhitespace }: FileDiffArgs) =>
    // eslint-disable-next-line react-hooks/rules-of-hooks -- 来源的 useIsDiffLoading
    useWorkspaceFilesValue(
      // eslint-disable-next-line react-hooks/rules-of-hooks
      React.useCallback(
        (service) => (service.diffStatus?.(root.id, path, scope, { ignoreWhitespace }) ?? "ready") === "loading",
        [root.id, path, ignoreWhitespace]
      )
    )
}

function useEdits(range: "lastRound" | "session") {
  return ({ conversationId, root }: FileChangeSourceArgs) => {
    // eslint-disable-next-line react-hooks/rules-of-hooks -- 这本身就是钩子（来源的 useChanges）
    const events = useConversationEvents(conversationId)
    // eslint-disable-next-line react-hooks/rules-of-hooks
    return React.useMemo(() => {
      if (events.length === 0) return EMPTY_CHANGES
      return changesFromEdits(editsInRange(events, range), root)
    }, [events, root])
  }
}

function useEditDiff(range: "lastRound" | "session") {
  return ({ conversationId, root, path, ignoreWhitespace }: FileDiffArgs): FileDiff | undefined => {
    /* eslint-disable react-hooks/rules-of-hooks -- 这本身就是钩子（来源的 useFileDiff） */
    const events = useConversationEvents(conversationId)
    const service = useWorkspaceFiles()
    // 版本变了（改名、仿真的新建）要重算：订阅文件服务，拿版本列表当依赖。
    const versions = useWorkspaceFilesValue(React.useCallback((s) => s.versions(root.id, path), [root.id, path]))
    return React.useMemo(() => {
      // 事件带了 diff 就用最后一份（同一个文件在这段里改了几次，最后一次的最贴近现在）。
      let eventDiff: string | undefined
      for (const event of editsInRange(events, range)) {
        for (const file of editedFiles(event)) {
          if (file.diff && relativePath(file.path ?? file.name, root) === path) eventDiff = file.diff
        }
      }
      if (eventDiff !== undefined) return { binary: false, diff: eventDiff }
      // 最近一次改动 = 最新的版本比上一个内容不一样的版本（工作区没改过时它和最近一次提交一样，要再往前找）。
      const [newest, ...older] = versions
      if (!newest) return undefined
      const after = service.read(root.id, path, newest.id)
      let before: ReturnType<typeof service.read>
      for (const version of older) {
        const content = service.read(root.id, path, version.id)
        if (content?.text !== after?.text) {
          before = content
          break
        }
      }
      if (after?.kind === "binary" || after?.kind === "image") return { binary: true, diff: "" }
      return {
        binary: false,
        diff: toUnifiedDiff(diffLines(before?.text ?? "", after?.text ?? "", { ignoreWhitespace })),
      }
    }, [events, root, path, versions, service, ignoreWhitespace])
    /* eslint-enable react-hooks/rules-of-hooks */
  }
}

export const BUILTIN_CHANGE_SOURCES: FileChangeSourceEntry[] = [
  {
    id: "uncommitted",
    icon: GitCommitHorizontalIcon,
    order: 10,
    label: () => t(NS, "source.uncommitted"),
    description: () => t(NS, "source.uncommittedDesc"),
    useChanges: useGit("uncommitted"),
    useIsChangesLoading: useGitLoading("uncommitted"),
    useFileDiff: useGitDiff("uncommitted"),
    useIsDiffLoading: useGitDiffLoading("uncommitted"),
  },
  {
    id: "branch",
    icon: GitBranchIcon,
    order: 20,
    label: () => t(NS, "source.vsMain"),
    description: () => t(NS, "source.vsMainDesc"),
    useChanges: useGit("branch"),
    useIsChangesLoading: useGitLoading("branch"),
    useFileDiff: useGitDiff("branch"),
    useIsDiffLoading: useGitDiffLoading("branch"),
  },
  {
    id: "lastRound",
    icon: MessageSquareDotIcon,
    order: 30,
    label: () => t(NS, "source.lastRound"),
    description: () => t(NS, "source.lastRoundDesc"),
    useChanges: useEdits("lastRound"),
    useFileDiff: useEditDiff("lastRound"),
  },
  {
    id: "session",
    icon: MessagesSquareIcon,
    order: 40,
    label: () => t(NS, "source.session"),
    description: () => t(NS, "source.sessionDesc"),
    useChanges: useEdits("session"),
    useFileDiff: useEditDiff("session"),
  },
]
