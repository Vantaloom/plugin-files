// 会话产物（builtin.tab-artifacts，L68）：右侧标签页里的产物预览标签，与新标签页的「产物」分区。停用即撤下，开着的产物标签一起关掉。

import { PackageIcon } from "lucide-react"
import type { Context } from "@vantaloom/workbench-kernel"

import { CONVERSATION_EVENTS } from "@vantaloom/plugin-sdk/plugins/conversation/extension-points"
import { type NewTabSectionContext, TABS_SLOTS } from "@vantaloom/plugin-sdk/plugins/tabs/extension-points"
import { FileTypeIcon } from "@vantaloom/plugin-sdk/shared/file-icons"
import { registerMessages, t } from "@vantaloom/plugin-sdk/shared/i18n"

import { ArtifactsSection, artifactTabTitle, ArtifactTabView } from "./artifact-views"
import { MESSAGES, NS } from "./i18n"

export const inject = ["ui", "tabs", "conversations", "machineFiles"]

export function apply(ctx: Context): void {
  ctx.effect(() => registerMessages(NS, MESSAGES))
  ctx.tabs.registerKind({
    id: "artifact",
    persistParams: ["id", "name", "conversationId"],
    title: () => t(NS, "kind.artifact"),
    icon: <PackageIcon />,
    launcher: false,
    singleton: false,
    titleOf: (tab) => artifactTabTitle(tab.params),
    iconOf: (tab) => <FileTypeIcon name={artifactTabTitle(tab.params)} />,
    render: (props) => <ArtifactTabView {...props} />,
  })
  ctx.ui.contributeSlot<NewTabSectionContext>(TABS_SLOTS.newTabSections, {
    id: "artifacts",
    order: 20,
    render: (c) => <ArtifactsSection {...c} />,
  })
  // 对话里点产物标记 / 产物卡片：在这个会话的标签页区打开它的预览标签（一个产物一个标签）。
  ctx.on(CONVERSATION_EVENTS.openArtifact, (groupId, artifact) => {
    ctx.tabs.setPaneOpen(true)
    ctx.tabs.open(groupId, "artifact", {
      key: artifact.id,
      params: { id: artifact.id, name: artifact.name, conversationId: groupId },
    })
  })
}
