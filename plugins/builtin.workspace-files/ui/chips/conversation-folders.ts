// 会话的可用文件夹：以会话记录为准。用户在芯片条上改、智能体用工具加、别的窗口改，都写进同一条记录。

import type { ConversationRecord } from "@vantaloom/plugin-sdk/plugins/conversation-data/api"

type NormalizeNodeId = (id?: string | null) => string
type FolderFields = Pick<ConversationRecord, "machine" | "workspaceRoots" | "remoteWorkspaces">

function folderUri(machine: string, pathOrUri: string): string {
  const trimmed = pathOrUri.trim()
  if (/^(?:machine|vantaloom|ftp):\/\//i.test(trimmed)) return trimmed
  return `machine://${machine}/${trimmed.replace(/\\/g, "/")}`
}

/** 记录里的文件夹：会话所在机器上的在前，其他机器上的在后。 */
export function conversationFolders(conversation: FolderFields, norm: NormalizeNodeId): string[] {
  return [
    ...(conversation.workspaceRoots ?? []).map((path) => folderUri(norm(conversation.machine), path)),
    ...(conversation.remoteWorkspaces ?? []).map((mount) => folderUri(norm(mount.nodeId), mount.path)),
  ]
}

function savedRoot(uri: string, norm: NormalizeNodeId): string {
  const match = /^(?:machine|vantaloom):\/\/([^/]+)\/(.+)$/i.exec(uri.trim())
  if (!match) return uri.trim()
  const host = norm(match[1])
  const path = match[2]!
  if (host !== "local") return `machine://${host}/${path.replace(/\\/g, "/")}`
  if (/^[A-Za-z]:/.test(path)) return path.replace(/\//g, "\\")
  return path.startsWith("/") ? path : `/${path}`
}

/** 用户改完文件夹后要存的内容。已有的远程文件夹留在原来的字段里，只读标记和名字才不丢，移除时也才真的移除。 */
export function foldersPatch(
  conversation: FolderFields,
  folders: readonly string[],
  norm: NormalizeNodeId
): Pick<ConversationRecord, "workspaceRoots" | "remoteWorkspaces"> {
  const mounts = (conversation.remoteWorkspaces ?? []).map((mount) => ({
    mount,
    uri: folderUri(norm(mount.nodeId), mount.path),
  }))
  const workspaceRoots = folders
    .filter((folder) => !mounts.some(({ uri }) => uri === folder))
    .map((folder) => savedRoot(folder, norm))
    .filter((path) => path.length > 0)
  if (mounts.length === 0) return { workspaceRoots }
  return {
    workspaceRoots,
    remoteWorkspaces: mounts.filter(({ uri }) => folders.includes(uri)).map(({ mount }) => mount),
  }
}
