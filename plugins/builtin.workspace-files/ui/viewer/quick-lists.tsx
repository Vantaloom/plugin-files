// 「速览」里内置的两组（贡献列表 FILE_QUICK_LISTS）：
//   · 同一目录：和当前文件同级的文件；
//   · 最近：这个会话里最近打开过的文件 + agent 最近读过 / 改过的文件（对话事件里带的文件），新的在前。

import * as React from "react"

import { useConversationEvents } from "@vantaloom/plugin-sdk/plugins/conversation-data/api"
import { t } from "@vantaloom/plugin-sdk/shared/i18n"
import { useWorkspaceFilesValue } from "../modules/workspace-files/api"

import type { FileQuickListArgs, FileQuickListEntry } from "../modules/file-viewer/extension-points"
import { useRecentFiles } from "./panel-store"
import { dirName, toRootRelative } from "./parts"
import { NS } from "./i18n"

const EMPTY: readonly string[] = []
const RECENT_LIMIT = 12

function useSiblings({ root, path }: FileQuickListArgs): readonly string[] {
  const dir = dirName(path)
  const entries = useWorkspaceFilesValue(React.useCallback((service) => service.list(root.id, dir), [root.id, dir]))
  return React.useMemo(
    () => (entries ? entries.filter((entry) => entry.kind === "file").map((entry) => entry.path) : EMPTY),
    [entries]
  )
}

function useRecent({ root, conversationId }: FileQuickListArgs): readonly string[] {
  const opened = useRecentFiles(conversationId)
  const events = useConversationEvents(conversationId)
  return React.useMemo(() => {
    const touched: string[] = []
    for (let i = events.length - 1; i >= 0 && touched.length < RECENT_LIMIT * 2; i--) {
      for (const file of events[i]!.files ?? []) {
        if (file.kind === "folder") continue
        const path = file.path ?? file.name
        if (path && /\.[^/\\.]+$/.test(path)) touched.push(toRootRelative(path, root))
      }
    }
    const seen = new Set<string>()
    const out: string[] = []
    for (const path of [...opened, ...touched]) {
      if (seen.has(path)) continue
      seen.add(path)
      out.push(path)
      if (out.length >= RECENT_LIMIT) break
    }
    return out
  }, [events, opened, root])
}

export const BUILTIN_QUICK_LISTS: FileQuickListEntry[] = [
  { id: "siblings", order: 10, label: () => t(NS, "sidebar.sameDir"), useFiles: useSiblings },
  { id: "recent", order: 20, label: () => t(NS, "sidebar.recent"), useFiles: useRecent },
]
