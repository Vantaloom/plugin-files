// 工作区文件的数据：经 `WorkspaceFilesService` 取目录树、文件内容（换行统一成 LF）和 Git 差异。

import { FolderTreeIcon } from "lucide-react"
import type { Context } from "@vantaloom/workbench-kernel"

import { registerMessages } from "@vantaloom/plugin-sdk/shared/i18n"

import { WORKSPACE_FILES_SERVICE } from "../modules/workspace-files/api"
import { BUILTIN_CHANGE_SOURCES } from "./change-sources"
import { FILE_CHANGE_SOURCES, type FileChangeSourceEntry } from "../modules/workspace-files/extension-points"
import { MESSAGES, NS } from "./i18n"
import { WorkspaceFilesServiceImpl } from "./service/workspace-files-service"

export const inject = ["shell", "ui", "backend"]
export const provides = [WORKSPACE_FILES_SERVICE]

export function apply(ctx: Context): void {
  ctx.effect(() => registerMessages(NS, MESSAGES, "builtin.workspace-files"))
  new WorkspaceFilesServiceImpl(ctx)
  for (const source of BUILTIN_CHANGE_SOURCES) ctx.ui.contribute<FileChangeSourceEntry>(FILE_CHANGE_SOURCES, source)
}
