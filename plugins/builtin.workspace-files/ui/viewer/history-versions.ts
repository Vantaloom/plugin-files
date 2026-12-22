// 文件标签里「工作区 / 提交」以外的版本（FILE_VERSION_SOURCES 登记的来源，比如会话文件夹插件的文件历史）：
// 拉清单、合进版本下拉（工作区在最前，其余按时间新到旧）、按需读某一版的内容。

import * as React from "react"
import { useContributions } from "@vantaloom/workbench-kernel"

import { toast } from "@vantaloom/ui/components/sonner"
import type { FileContent, FileVersion, WorkspaceRoot } from "../modules/workspace-files/api"
import {
  FILE_VERSION_SOURCES,
  type FileVersionArgs,
  type FileVersionSourceEntry,
} from "../modules/workspace-files/extension-points"
import { t } from "@vantaloom/plugin-sdk/shared/i18n"

import { NS } from "./i18n"

const NO_VERSIONS: FileVersion[] = []

/** 来源给的版本；refreshKey 变了（文件又被改了）就重新拉。 */
export function useHistoryVersions(
  conversationId: string,
  root: WorkspaceRoot,
  path: string,
  refreshKey: unknown
): { versions: FileVersion[]; sources: readonly FileVersionSourceEntry[] } {
  const sources = useContributions<FileVersionSourceEntry>(FILE_VERSION_SOURCES)
  const [versions, setVersions] = React.useState<FileVersion[]>(NO_VERSIONS)
  React.useEffect(() => {
    if (sources.length === 0) {
      setVersions(NO_VERSIONS)
      return
    }
    let disposed = false
    const args: FileVersionArgs = { conversationId, root, path }
    void Promise.all(
      sources.map((source) =>
        source.listVersions(args).catch((err: unknown) => {
          if (!disposed) toast.error(t(NS, "version.historyFailed", { error: err instanceof Error ? err.message : String(err) }))
          return NO_VERSIONS
        })
      )
    ).then((lists) => {
      if (!disposed) setVersions(lists.flat())
    })
    return () => {
      disposed = true
    }
  }, [sources, conversationId, root, path, refreshKey])
  return { versions, sources }
}

/** 工作区在最前，其余（提交 + 历史）按时间新到旧。 */
export function mergeVersions(base: readonly FileVersion[], extra: readonly FileVersion[]): readonly FileVersion[] {
  if (extra.length === 0) return base
  const working = base.filter((v) => v.kind === "working")
  const rest = [...base.filter((v) => v.kind !== "working"), ...extra].sort((a, b) => b.at - a.at)
  return [...working, ...rest]
}

export type HistoryContentStatus = "ready" | "loading" | "error"

/** 读一个 history 版本的内容（不是 history 版本时什么都不做）。 */
export function useHistoryContent(
  conversationId: string,
  root: WorkspaceRoot,
  path: string,
  version: FileVersion | undefined,
  sources: readonly FileVersionSourceEntry[]
): { content: FileContent | undefined; status: HistoryContentStatus } {
  const [state, setState] = React.useState<{ id: string; content?: FileContent; status: HistoryContentStatus }>({
    id: "",
    status: "loading",
  })
  const id = version?.kind === "history" ? version.id : ""
  React.useEffect(() => {
    if (!version || version.kind !== "history") return
    const source = sources.find((s) => s.id === version.sourceId)
    if (!source) {
      setState({ id: version.id, status: "error" })
      return
    }
    let disposed = false
    setState({ id: version.id, status: "loading" })
    source
      .readVersion({ conversationId, root, path }, version)
      .then((content) => !disposed && setState({ id: version.id, content, status: "ready" }))
      .catch((err: unknown) => {
        if (disposed) return
        setState({ id: version.id, status: "error" })
        toast.error(t(NS, "version.historyReadFailed", { error: err instanceof Error ? err.message : String(err) }))
      })
    return () => {
      disposed = true
    }
  }, [version, sources, conversationId, root, path])
  if (!id) return { content: undefined, status: "ready" }
  if (state.id !== id) return { content: undefined, status: "loading" }
  return { content: state.content, status: state.status }
}
