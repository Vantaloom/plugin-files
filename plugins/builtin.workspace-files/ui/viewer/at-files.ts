// 输入框里「@」的候选：当前会话各个工作根里名字（或路径）含输入的字的文件和文件夹——后端在整棵目录索引里找
// （SearchWorkspacePaths），不受前端只拉过哪几层目录的限制。没输入时列出工作根本身。选中落成 @"完整路径"，和文件卡片
// 拖进输入框、文件标签「在对话框内引用」同一个写法（多个工作根时也不会指错）。

import type { PromptCommandItem } from "@vantaloom/plugin-sdk/plugins/composer/api"
import type { WorkspaceFilesService, WorkspaceRoot } from "../modules/workspace-files/api"
import { fileTokenRaw } from "@vantaloom/plugin-sdk/plugins/composer/prompt-token-parse"
import { t } from "@vantaloom/plugin-sdk/shared/i18n"

import { NS } from "./i18n"

const LIMIT = 30

function dirOf(path: string): string {
  const index = path.lastIndexOf("/")
  return index > 0 ? path.slice(0, index) : ""
}

function fullPath(root: WorkspaceRoot, relPath: string): string {
  const base = root.displayPath.replace(/[\\/]+$/, "")
  if (!relPath) return base
  const sep = base.includes("\\") ? "\\" : "/"
  return `${base}${sep}${relPath.split("/").join(sep)}`
}

export async function searchWorkspaceFiles(
  service: WorkspaceFilesService,
  conversationId: string,
  query: string
): Promise<PromptCommandItem[]> {
  const roots = service.roots(conversationId)
  const needle = query.trim()
  if (!needle) {
    return roots.map((root) => ({
      id: `root:${root.id}`,
      kind: "file",
      insert: fileTokenRaw(fullPath(root, ""), true),
      display: root.scratchpad ? t(NS, "at.scratchpad") : root.name,
      description: root.displayPath,
      group: t(NS, "at.roots"),
    }))
  }
  const perRoot = await Promise.all(roots.map(async (root) => ({ root, entries: await service.search(root.id, needle, LIMIT) })))
  const out: PromptCommandItem[] = []
  for (const { root, entries } of perRoot) {
    for (const entry of entries) {
      const folder = entry.kind === "folder"
      out.push({
        id: `${root.id}:${entry.path}`,
        kind: "file",
        insert: fileTokenRaw(fullPath(root, entry.path), folder),
        display: folder ? `${entry.name}/` : entry.name,
        description: [roots.length > 1 ? root.name : "", dirOf(entry.path)].filter(Boolean).join(" · ") || undefined,
        group: t(NS, "at.files"),
      })
    }
  }
  return out.slice(0, LIMIT)
}
