// 输入框上方的芯片条（「本机 / 工作文件夹 / 加文件夹」）：
// 与 `workspaceFiles` 实时双向联动——默认读取当前会话真实工作区根目录，新增或移除可访问文件夹时立即同步驱动右侧文件树与 Git 仓库扫描。

import { MonitorIcon } from "lucide-react"
import * as React from "react"

import { type Context, useWorkbench } from "@vantaloom/workbench-kernel"

import { type ComposerSlotContext, CONVERSATION_SLOTS } from "@vantaloom/plugin-sdk/plugins/conversation/extension-points"
import { useConversations } from "@vantaloom/plugin-sdk/plugins/conversation-data/api"
import {
  useWorkspaceFiles,
  useWorkspaceFilesValue,
  type WorkspaceFilesService,
} from "../modules/workspace-files/api"
import { registerMessages, t } from "@vantaloom/plugin-sdk/shared/i18n"

import { ComposerContextChips } from "./composer-context-chips"
import { MESSAGES, NS } from "./i18n"
import { safeDecodeVfsComponent } from "./shims"

const customFolderState = new Map<string, string[]>()

function toFolderUri(defaultMachine: string | undefined, rawPathOrUri: string): string {
  const trimmed = rawPathOrUri.trim()
  if (/^(?:machine|vantaloom|ftp):\/\//i.test(trimmed)) {
    return trimmed
  }
  const host = defaultMachine || "local"
  return `machine://${host}/${trimmed.replace(/\\/g, "/")}`
}

function toPersistedWorkspaceRoot(
  uri: string,
  normalizeNodeId?: (id?: string | null) => string
): string {
  const trimmed = uri.trim()
  if (!trimmed) return ""
  const match = /^(?:machine|vantaloom):\/\/([^/]+)\/(.+)$/i.exec(trimmed)
  if (!match) return trimmed
  const rawHost = safeDecodeVfsComponent(match[1] || "local")
  const host = normalizeNodeId ? normalizeNodeId(rawHost) : (rawHost.trim() || "local")
  const body = match[2]!
  // Preserve `machine://<nodeId>/...` URIs for remote workspace roots instead of stripping to local!
  if (host && host !== "local") {
    return `machine://${host}/${body.replace(/\\/g, "/")}`
  }
  if (/^[A-Za-z]:/.test(body)) {
    return body.replace(/\//g, "\\")
  }
  return body.startsWith("/") ? body : `/${body}`
}

function ContextChipsSlot({ conversation }: ComposerSlotContext) {
  const ctx = useWorkbench()
  const conversations = useConversations()
  const workspaceFiles = useWorkspaceFiles()
  const norm = React.useCallback(
    (id?: string | null) =>
      ctx.backend?.normalizeNodeId ? ctx.backend.normalizeNodeId(id) : (id?.trim() || "local"),
    [ctx.backend]
  )
  const ownerHostId = norm(conversation.machine)

  const liveRoots = useWorkspaceFilesValue(
    React.useCallback(
      (svc: WorkspaceFilesService) => svc.roots(conversation.id),
      [conversation.id]
    )
  )

  const hostIds = React.useMemo(
    () =>
      (conversation.accessibleMachineIds ?? []).filter(
        (id) => id.trim().length > 0 && id !== ownerHostId
      ),
    [conversation.accessibleMachineIds, ownerHostId]
  )
  const [customFolders, setCustomFolders] = React.useState<string[] | null>(
    () => customFolderState.get(conversation.id) ?? null
  )

  React.useEffect(() => {
    setCustomFolders(customFolderState.get(conversation.id) ?? null)
  }, [conversation.id])

  const savedRootsKey = (conversation.workspaceRoots ?? []).join("\n")
  React.useEffect(() => {
    if (!conversation.id) return
    const saved = conversation.workspaceRoots ?? []
    // 没选文件夹也同步一次（空列表）：回来的根目录里有这个会话的草稿区，文件卡片才看得到它。
    if (!customFolderState.has(conversation.id)) {
      const uris = saved.map((p) => toFolderUri(ownerHostId, p))
      workspaceFiles.syncConversationRoots?.(conversation.id, uris)
    }
  }, [conversation.id, ownerHostId, savedRootsKey, conversation.workspaceRoots, workspaceFiles])

  const derivedFolders = React.useMemo(() => {
    // 草稿区（scratchpad）与智能体自己的原生目录（agentNative）不是用户选的工作文件夹，这里不出现。
    const chosen = liveRoots.filter((r) => !r.scratchpad && !r.agentNative)
    if (chosen.length > 0) {
      return chosen.map((r) => toFolderUri(r.machine || ownerHostId, r.displayPath))
    }
    const saved = conversation.workspaceRoots ?? []
    return saved.map((p) => toFolderUri(ownerHostId, p))
  }, [conversation.workspaceRoots, liveRoots, ownerHostId])

  const activeFolders = customFolders ?? derivedFolders

  const handleHostsChange = React.useCallback(
    (nextHosts: string[]) => {
      const accessibleMachineIds = [
        ...new Set(
          nextHosts
            .map((id) => id.trim())
            .filter((id) => id.length > 0 && id !== ownerHostId)
        ),
      ]
      conversations.update(conversation.id, { accessibleMachineIds })
    },
    [conversation.id, conversations, ownerHostId]
  )

  const handleFoldersChange = React.useCallback(
    (nextFolders: string[]) => {
      customFolderState.set(conversation.id, nextFolders)
      setCustomFolders(nextFolders)
      workspaceFiles.syncConversationRoots?.(conversation.id, nextFolders)
      const persistedRoots = nextFolders
        .map((uri) => toPersistedWorkspaceRoot(uri, norm))
        .filter((p) => p.length > 0)
      conversations.update(conversation.id, { workspaceRoots: persistedRoots })
    },
    [conversation.id, conversations, norm, workspaceFiles]
  )

  return (
    <ComposerContextChips
      hostIds={hostIds}
      ownerHostId={ownerHostId}
      folders={activeFolders}
      onHostsChange={handleHostsChange}
      onFoldersChange={handleFoldersChange}
    />
  )
}

function msg(key: keyof typeof MESSAGES.zh): string {
  const val = t(NS, key)
  return val === key ? MESSAGES.zh[key] : val
}

export const inject = ["ui", "workspaceFiles", "conversations"]

export function apply(ctx: Context): void {
  ctx.effect(() => registerMessages(NS, MESSAGES, "builtin.workspace-files"))
  ctx.ui.contributeSlot<ComposerSlotContext>(CONVERSATION_SLOTS.composerContextBar, {
    id: "hosts-folders",
    order: 10,
    render: (c) => <ContextChipsSlot {...c} />,
  })
}
