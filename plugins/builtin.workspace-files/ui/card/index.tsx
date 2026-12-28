// 右侧卡片「文件」（builtin.companion-files）：右轨第 3 个按钮。当前对话的工作区文件树（旧版文件浏览器搬来），旁边标变更。
//
// Cordis：
//   · 数据来自服务 `workspaceFiles`（core.workspace-files 提供，契约 plugins/workspace-files/api.ts）；
//   · 变更从哪来：贡献列表 FILE_CHANGE_SOURCES（归 core.workspace-files，内置四种）；
//   · 贡献列表 FILE_NODE_ACTIONS（右键菜单里追加的动作）；
//   · 事件 FILES_EVENTS.reveal（定位到某一项），并接对话的「探索的文件夹」事件；
//   · 面板挂在缝 companion.panel.files 上，别的插件能 wrap / override。

import "./files.css"

import { DiffIcon, ExternalLinkIcon, FolderTreeIcon, LinkIcon, StarIcon, TextCursorInputIcon } from "lucide-react"

import { toast } from "@vantaloom/ui/components/sonner"
import { copyTextToClipboard } from "@vantaloom/ui/lib/clipboard"
import { type Context, Seam } from "@vantaloom/workbench-kernel"
import { CompanionFileGlyph } from "@vantaloom/plugin-sdk/plugins/companion/api"
import { CONVERSATION_EVENTS } from "@vantaloom/plugin-sdk/plugins/conversation/extension-points"

import {
  FILE_NODE_ACTIONS,
  type FileNodeActionEntry,
  FILES_EVENTS,
  FILES_PANEL_SEAM,
} from "../modules/companion-files/extension-points"
import { FilesCompanionPanel } from "./files-panel"
import { fullPathOf } from "./full-path"
import "../../../builtin.machine-files/ui/modules/machine-files/api"
import { clearRevealRequest, requestReveal } from "./reveal"
import { t } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS, MESSAGES } from "./i18n"
import { registerMessages } from "@vantaloom/plugin-sdk/shared/i18n"

export const inject = ["shell", "ui", "tabs", "conversations", "workspaceFiles"]

export function apply(ctx: Context): void {
  ctx.effect(() => registerMessages(NS, MESSAGES))
  ctx.effect(() => () => clearRevealRequest(), "companion-files.reveal")
  ctx.ui.defineSeam(FILES_PANEL_SEAM, FilesCompanionPanel)

  ctx.ui.contribute<FileNodeActionEntry>(FILE_NODE_ACTIONS, {
    id: "open-diff",
    order: 10,
    label: () => t(NS, "tree.viewChanges"),
    icon: DiffIcon,
    when: (target) => !target.isFolder && Boolean(target.change) && Boolean(target.conversationId),
    run: (target) =>
      ctx.emit(CONVERSATION_EVENTS.openDiff, target.conversationId!, {
        name: target.name,
        path: target.path,
        kind: "diff",
        additions: target.change?.additions,
        deletions: target.change?.deletions,
      }),
  })
  // 需要机器文件插件的几项：它停用时只少这几项，文件树照常。
  ctx.inject(["machineFiles"], (inner) => {
    const failed = (key: "tree.openFailed" | "tree.favoriteFailed") => (error: unknown) =>
      void toast.error(t(NS, key, { message: error instanceof Error ? error.message : String(error) }))
    const open = (id: string, label: "tree.openWithSystem" | "tree.openInManager", folder: boolean) =>
      inner.ui.contribute<FileNodeActionEntry>(FILE_NODE_ACTIONS, {
        id,
        order: 1,
        label: () => t(NS, label),
        icon: ExternalLinkIcon,
        // 只对本机：别的机器会开在那台机器的屏幕上。
        when: (target) => target.isFolder === folder && !target.root.machine && target.change?.status !== "deleted",
        run: (target) => {
          inner.machineFiles.openWithSystem({ id: "local" }, fullPathOf(target.root.displayPath, target.path))
            .catch(failed("tree.openFailed"))
        },
      })
    open("open-with-system", "tree.openWithSystem", false)
    open("open-in-manager", "tree.openInManager", true)
    inner.ui.contribute<FileNodeActionEntry>(FILE_NODE_ACTIONS, {
      id: "add-favorite",
      order: 5,
      label: () => t(NS, "tree.addFavorite"),
      icon: StarIcon,
      when: (target) => target.isFolder && target.change?.status !== "deleted",
      run: (target) => {
        inner.machineFiles
          .addFavorite?.({ id: target.root.machine ?? "local" }, fullPathOf(target.root.displayPath, target.path))
          .then(() => void toast.success(t(NS, "tree.favoriteAdded")), failed("tree.favoriteFailed"))
      },
    })
  })
  ctx.ui.contribute<FileNodeActionEntry>(FILE_NODE_ACTIONS, {
    id: "copy-name",
    order: 15,
    label: () => t(NS, "tree.copyName"),
    icon: TextCursorInputIcon,
    run: (target) => {
      const failed = () => void toast.error(t(NS, "tree.copyFailed"))
      void copyTextToClipboard(target.name).then((ok) => (ok ? undefined : failed()), failed)
    },
  })
  ctx.ui.contribute<FileNodeActionEntry>(FILE_NODE_ACTIONS, {
    id: "copy-relative-path",
    order: 20,
    label: () => t(NS, "tree.copyRelPath"),
    icon: LinkIcon,
    // 工作根本身没有相对路径。
    when: (target) => target.path !== "",
    run: (target) => {
      void copyTextToClipboard(target.path)
        .then((ok) => {
          if (!ok) toast.error(t(NS, "tree.copyFailed"))
        })
        .catch(() => {
          toast.error(t(NS, "tree.copyFailed"))
        })
      ctx.shell.record("files", `复制相对路径 ${target.path}`)
    },
  })

  // 定位：打开卡片、展开上面的文件夹、选中。对话里「探索」的文件夹名点了也走这里。
  ctx.on(FILES_EVENTS.reveal, (path) => {
    ctx.shell.openCompanion("files")
    requestReveal(path)
  })
  ctx.on(CONVERSATION_EVENTS.openFolder, (_groupId, path) => ctx.emit(FILES_EVENTS.reveal, path))

  ctx.shell.registerCompanionItem({
    id: "files",
    label: () => t(NS, "panel.title"),
    order: 30,
    icon: ({ active }) => <CompanionFileGlyph active={active} />,
    panel: () => <Seam id={FILES_PANEL_SEAM} />,
  })
}
