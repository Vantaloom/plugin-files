// 不在工作区里的一份内容（会话产物的快照，L68）按文件标签页同一套预览器画：贡献列表 FILE_PREVIEWERS 挑第一个认的，
// 都不认（或要看原文）按代码画。和文件标签页是同一份渲染，不另写一套。

import * as React from "react"

import { cn } from "@vantaloom/ui/lib/utils"
import { useContributions } from "@vantaloom/workbench-kernel"
import type { FileContent } from "../modules/workspace-files/api"

import { CodeView } from "./code-view"
import { FILE_PREVIEWERS, type FilePreviewerEntry } from "../modules/file-viewer/extension-points"

/** 一份内容按预览器画（path 只用来认类型，可以就是文件名）。放在一个会滚动的容器里。 */
export function FilePreview({ path, content, raw = false }: { path: string; content: FileContent; raw?: boolean }) {
  const previewers = useContributions<FilePreviewerEntry>(FILE_PREVIEWERS)
  const previewer = previewers.find((entry) => entry.match(path, content))
  const showRaw = raw && Boolean(previewer?.rendered) && content.kind === "text"
  return (
    <div className={cn("vtl-view-fade-in min-h-full", previewer?.fill && !showRaw && "h-full")}>
      {showRaw || !previewer ? <CodeView text={content.text ?? ""} path={path} /> : previewer.render({ path, content })}
    </div>
  )
}
