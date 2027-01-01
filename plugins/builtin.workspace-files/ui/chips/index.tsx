// 输入框上方的芯片条（「本机 / 工作文件夹 / 加文件夹」）：
// 文件夹以会话记录为准（conversation-folders.ts），记录一变就同步右侧文件树与 Git 仓库扫描。

import { MonitorIcon } from "lucide-react"
import * as React from "react"

import { type Context, useWorkbench } from "@vantaloom/workbench-kernel"
import { toast } from "@vantaloom/ui/components/sonner"

import { type ComposerSlotContext, CONVERSATION_SLOTS } from "@vantaloom/plugin-sdk/plugins/conversation/extension-points"
import { useConversations } from "@vantaloom/plugin-sdk/plugins/conversation-data/api"
import { useWorkspaceFiles } from "../modules/workspace-files/api"
import { registerMessages, t } from "@vantaloom/plugin-sdk/shared/i18n"

import { ComposerContextChips } from "./composer-context-chips"
import { conversationFolders, foldersPatch } from "./conversation-folders"
import { MESSAGES, NS } from "./i18n"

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

  const hostIds = React.useMemo(
    () =>
      (conversation.accessibleMachineIds ?? []).filter(
        (id) => id.trim().length > 0 && id !== ownerHostId
      ),
    [conversation.accessibleMachineIds, ownerHostId]
  )
  const folders = React.useMemo(() => conversationFolders(conversation, norm), [conversation, norm])
  const foldersKey = folders.join("\n")
  React.useEffect(() => {
    if (!conversation.id) return
    // 没选文件夹也同步一次（空列表）：回来的根目录里有这个会话的草稿区，文件卡片才看得到它。
    workspaceFiles.syncConversationRoots?.(conversation.id, foldersKey ? foldersKey.split("\n") : [], ownerHostId)
  }, [conversation.id, foldersKey, ownerHostId, workspaceFiles])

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
      const patch = foldersPatch(conversation, nextFolders, norm, ctx.backend?.getConnectionSnapshot?.().canonicalNodeId)
      if (!patch) {
        toast.error(msg("folder.missingIdentity"))
        return
      }
      conversations.update(conversation.id, patch)
    },
    [conversation, conversations, norm, ctx.backend]
  )

  return (
    <ComposerContextChips
      hostIds={hostIds}
      ownerHostId={ownerHostId}
      folders={folders}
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
  ctx.effect(() => registerMessages(NS, MESSAGES))
  ctx.ui.contributeSlot<ComposerSlotContext>(CONVERSATION_SLOTS.composerContextBar, {
    id: "hosts-folders",
    order: 10,
    render: (c) => <ContextChipsSlot {...c} />,
  })
}
