// 选文件 / 选文件夹（builtin.file-picker）：服务 `filePicker`（api.ts）+ 主画布上层的弹窗宿主（picker-dialog.tsx）。
// 文件系统的数据来自 core.machine-files，机器标签来自多机互联（停用时只有本机一个标签）。

import { FolderOpenIcon } from "lucide-react"
import type { Context } from "@vantaloom/workbench-kernel"

import { SHELL_SLOTS } from "@vantaloom/plugin-sdk/plugins/shell/extension-points"
import { registerMessages } from "@vantaloom/plugin-sdk/shared/i18n"

import { FILE_PICKER_SERVICE } from "@vantaloom/plugin-sdk/shared/file-picker"
import { MESSAGES, NS } from "./i18n"
import { FilePickerHost } from "./picker-dialog"
import { FilePickerServiceImpl } from "./service"

export const inject = ["ui", "machineFiles"]
export const provides = [FILE_PICKER_SERVICE]

export function apply(ctx: Context): void {
  ctx.effect(() => registerMessages(NS, MESSAGES, "builtin.machine-files"))
  const service = new FilePickerServiceImpl(ctx)
  ctx.ui.contributeSlot(SHELL_SLOTS.stageOverlay, { id: "file-picker.dialog", render: () => <FilePickerHost service={service} /> })
}
