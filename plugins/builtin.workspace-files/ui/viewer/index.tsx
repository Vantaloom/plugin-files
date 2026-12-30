// 文件标签页与「改动」标签页（plugins/file-viewer）：
//   · builtin.tab-file：标签类型 "file"（一个文件一个标签）。表头：侧栏（速览 / 搜索）、文件名、版本、复制、比较版本、
//     显示原文、下载、在对话框内引用。对话里点文件名（CONVERSATION_EVENTS.openFile）在这里打开。
//     扩展点：贡献列表 FILE_PREVIEWERS（文件怎么画）、FILE_QUICK_LISTS（速览里的几组）、插槽 FILE_VIEWER_SLOTS.headerActions。
//   · builtin.tab-changes：标签类型 "changes"（旧版变更浏览器搬来）。来源是工作区文件插件的贡献列表
//     FILE_CHANGE_SOURCES（和右侧「文件」卡片同一份）；对话里编辑行的「+N −M」（CONVERSATION_EVENTS.openDiff）在这里打开。
// 两个都只经服务 workspaceFiles 取数据（core.workspace-files，今天是仿真）。

import "./file-viewer.css"

import { FileCodeIcon, FileDiffIcon, FileTextIcon } from "lucide-react"

import type { Context, TabRenderProps } from "@vantaloom/workbench-kernel"
import {
  type ComposerCommandSource,
  CONVERSATION_EVENTS,
  CONVERSATION_LISTS,
  CONVERSATION_SLOTS,
  type ConversationFileMenuContext,
  type LocalImageLoaderEntry,
} from "@vantaloom/plugin-sdk/plugins/conversation/extension-points"
import { FileTypeIcon } from "../modules/workspace-files/api"
import { FILE_VERSION_SOURCES, type FileVersionSourceEntry } from "../modules/workspace-files/extension-points"

import { agentHistoryVersions } from "./agent-history-versions"
import { FileManagerAction } from "./file-manager-action"
import { buildFileTabOpenOptions } from "./file-ref-open-core"
import { searchWorkspaceFiles } from "./at-files"
import { openFileRef, revealFileRef, resolveLocalImageUrl } from "./file-ref-open"
import { ChangesTabView } from "./changes-tab"
import { diffTabTitle, DiffTabView } from "./diff-tab"
import {
  FILE_PREVIEWERS,
  FILE_QUICK_LISTS,
  FILE_VIEWER_EVENTS,
  type FilePreviewerEntry,
  type OpenDiffTabRequest,
  type FileQuickListEntry,
} from "../modules/file-viewer/extension-points"
import { fileTabTitle, FileTabView } from "./file-tab"
import { BUILTIN_PREVIEWERS } from "./previewers"
import { BUILTIN_QUICK_LISTS } from "./quick-lists"
import { t } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS, MESSAGES } from "./i18n"
import { registerMessages } from "@vantaloom/plugin-sdk/shared/i18n"

const fileTab = (props: TabRenderProps) => <FileTabView {...props} />
const changesTab = (props: TabRenderProps) => <ChangesTabView {...props} />
const diffTab = (props: TabRenderProps) => <DiffTabView {...props} />

export const fileTabs = {
  inject: ["ui", "shell", "tabs", "backend", "workspaceFiles", "conversations", "machineFiles"],
  apply(ctx: Context) {
    // 输入框里打「@」：按名字找当前会话工作区里的文件，选中落成 @"路径"（和文件标签的「在对话框内引用」同一个写法）。
    ctx.ui.contribute<ComposerCommandSource>(CONVERSATION_LISTS.commandSources, {
      id: "workspace-files",
      order: 10,
      trigger: "at",
      search: (query, { conversationId }) => searchWorkspaceFiles(ctx.workspaceFiles, conversationId, query),
    })
    ctx.effect(() => registerMessages(NS, MESSAGES))
    ctx.ui.contributeSlot<ConversationFileMenuContext>(CONVERSATION_SLOTS.fileMenu, {
      id: "workspace-files.reveal",
      render: (target) => <FileManagerAction {...target} />,
    })
    ctx.ui.contribute<FileVersionSourceEntry>(FILE_VERSION_SOURCES, agentHistoryVersions(ctx))
    for (const previewer of BUILTIN_PREVIEWERS) ctx.ui.contribute<FilePreviewerEntry>(FILE_PREVIEWERS, previewer)
    for (const list of BUILTIN_QUICK_LISTS) ctx.ui.contribute<FileQuickListEntry>(FILE_QUICK_LISTS, list)
    ctx.tabs.registerKind({
      id: "file",
      persistParams: ["path", "rootId", "machine", "line"],
      title: () => t(NS, "file.title"),
      icon: <FileCodeIcon />,
      launcher: false,
      singleton: false,
      titleOf: (tab) => fileTabTitle(tab.params),
      // 标签上按文件类型给彩色图标（一排文件标签一眼分得清，2026-12-01 用户要的）。
      iconOf: (tab) => <FileTypeIcon name={fileTabTitle(tab.params)} />,
      render: fileTab,
    })
    ctx.on(CONVERSATION_EVENTS.openFile, (groupId, file) => {
      const path = file.path ?? file.name
      ctx.tabs.setPaneOpen(true)
      ctx.tabs.open(groupId, "file", buildFileTabOpenOptions({
        path,
        machine: file.machineId,
        rootId: file.rootId,
        normalizeNodeId: (id) => ctx.backend.normalizeNodeId(id),
      }))
    })
    // 回复里的文件引用、产物的源文件、行内本地图片（L68、L88）：点的时候才找，找不到提示（file-ref-open.ts）。
    ctx.on(CONVERSATION_EVENTS.openFileRef, (groupId, ref) => void openFileRef(ctx, groupId, ref))
    ctx.on(CONVERSATION_EVENTS.revealFileRef, (groupId, ref) => void revealFileRef(ctx, groupId, ref))
    ctx.ui.contribute<LocalImageLoaderEntry>(CONVERSATION_LISTS.localImageLoaders, {
      id: "workspace-and-agent-files",
      order: 10,
      load: (conversationId, target) => resolveLocalImageUrl(ctx, conversationId, target),
    })
  },
}

let focusNonce = 0

export const changesTabs = {
  inject: ["ui", "shell", "tabs", "workspaceFiles", "conversations"],
  apply(ctx: Context) {
    ctx.effect(() => registerMessages(NS, MESSAGES))
    ctx.tabs.registerKind({
      id: "changes",
      persistParams: [],
      title: () => t(NS, "changes.title"),
      icon: <FileDiffIcon />,
      order: 20,
      keywords: t(NS, "changes.keywords"),
      render: changesTab,
    })
    ctx.tabs.registerKind({
      id: "diff",
      persistParams: ["path", "rootId", "repoId", "scope", "commitHash", "additions", "deletions", "binary", "editId"],
      title: () => t(NS, "diffTab.title"),
      icon: <FileDiffIcon />,
      launcher: false,
      singleton: false,
      titleOf: (tab) => diffTabTitle(tab.params),
      iconOf: (tab) => <FileTypeIcon name={typeof tab.params?.path === "string" ? tab.params.path : "diff"} />,
      render: diffTab,
    })
    ctx.on(CONVERSATION_EVENTS.openDiff, (groupId, file) => {
      // 对话里一次编辑带着自己的 diff：开一个只看这一次改动的差异标签（一次编辑的一个文件一个标签），
      // 而不是「改动」标签里这个文件累计的改动。
      if (file.diff?.trim()) {
        const path = file.path ?? file.name
        const req: OpenDiffTabRequest = {
          path,
          inlineDiff: file.diff,
          additions: file.additions,
          deletions: file.deletions,
        }
        ctx.tabs.setPaneOpen(true)
        const key = `edit:${file.mutationId ?? file.id ?? ""}:${path}`
        const params = { ...req, editId: file.mutationId ?? file.id ?? "" }
        const tabId = ctx.tabs.open(groupId, "diff", { key, params })
        if (tabId) ctx.tabs.update(groupId, tabId, { params })
        return
      }
      // 同一个文件再点一次也要重新定位：带一个递增的 nonce。
      const params = { focus: { path: file.path ?? file.name, nonce: ++focusNonce } }
      ctx.tabs.setPaneOpen(true)
      const tabId = ctx.tabs.open(groupId, "changes", { params })
      if (tabId) ctx.tabs.update(groupId, tabId, { params })
    })
    ctx.on(FILE_VIEWER_EVENTS.openDiffTab, (groupId, req) => {
      const key = `${req.repoId ?? req.rootId ?? "ws"}:${req.commitHash ?? req.scope ?? "working"}:${req.path}`
      const params: Record<string, unknown> = { ...req }
      ctx.tabs.setPaneOpen(true)
      const tabId = ctx.tabs.open(groupId, "diff", { key, params })
      if (tabId) ctx.tabs.update(groupId, tabId, { params })
    })
  },
}
