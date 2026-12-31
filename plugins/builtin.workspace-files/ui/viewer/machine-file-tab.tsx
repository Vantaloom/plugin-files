// 工作区以外的文件（H4：智能体读过的图片、临时目录里的截图、无工作区会话阅读的文件……）：路径不在这个会话的任何工作区里时，
// 文件标签经 builtin.machine-files 在会话所在的机器上把它读来只读地看——图片画出来、文字按代码看、其余给大小。
// 顶栏左侧「大字文件名 + 小字全路径」总宽度严格受限，右侧提供复制、下载与引用按钮，确保长文件名时按钮永远完整露出。

import * as React from "react"
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  FolderIcon,
  MessageSquareQuoteIcon,
} from "lucide-react"

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@vantaloom/ui/components/dropdown-menu"
import { toast } from "@vantaloom/ui/components/sonner"
import { copyTextToClipboard } from "@vantaloom/ui/lib/clipboard"
import { useTabsLayout, useWorkbench } from "@vantaloom/workbench-kernel"

import { CONVERSATION_EVENTS } from "@vantaloom/plugin-sdk/plugins/conversation/extension-points"
import { useConversation } from "@vantaloom/plugin-sdk/plugins/conversation-data/api"
import { type MachineFileContent, useMachineFiles } from "../../../builtin.machine-files/ui/modules/machine-files/api"
import { FileTypeIcon } from "../modules/workspace-files/api"
import { EmptyState } from "@vantaloom/plugin-sdk/shared/empty-state"
import { useT } from "@vantaloom/plugin-sdk/shared/i18n"
import { ImageViewer, type ImageViewerAction } from "@vantaloom/plugin-sdk/shared/media/image-viewer"
import { VideoPlayer } from "@vantaloom/plugin-sdk/shared/media/video-player"
import { svgIntrinsicSize } from "@vantaloom/plugin-sdk/shared/media/media-format"
import { MENU_CONTENT_CLASS } from "@vantaloom/plugin-sdk/shared/menu"
import { TabHeader, TabHeaderButton, TabHeaderLead, TabHeaderSpacer } from "@vantaloom/plugin-sdk/shared/tab-header"

import { CodeView } from "./code-view"
import { downloadFileLikeContent, imageToPng, writeClipboard } from "./file-clipboard-and-compare"
import { NS } from "./i18n"
import { baseName } from "./parts"
import { BinaryPreview, formatSize } from "./previewers"

const IMAGE_ACTIONS: readonly ImageViewerAction[] = ["download", "copy"]

/** 绝对路径（Windows 盘符 / UNC，或 /）。工作区里打开的文件给的是相对路径。 */
export function isAbsolutePath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\") || path.startsWith("/")
}

export function MachineFileTab({
  active,
  groupId,
  path,
  machine: machineOverride,
  focusLine,
  focusKey,
}: {
  active: boolean
  groupId: string
  path: string
  machine?: string
  focusLine?: number
  focusKey?: unknown
}) {
  const _t = useT(NS)
  const ctx = useWorkbench()
  const layout = useTabsLayout()
  const files = useMachineFiles()
  const convMachine = useConversation(groupId).record.machine
  const machine = machineOverride || convMachine || "local"
  const [content, setContent] = React.useState<MachineFileContent | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [copied, setCopied] = React.useState(false)

  React.useEffect(() => {
    let disposed = false
    setContent(null)
    setError(null)
    files
      .readFile({ id: machine }, path)
      .then((res) => !disposed && setContent(res))
      .catch((err: unknown) => !disposed && setError(err instanceof Error ? err.message : String(err)))
    return () => {
      disposed = true
    }
  }, [files, machine, path])

  const name = baseName(path)
  const readable = Boolean(content && content.exists && !content.tooLarge)
  const canDownload = Boolean(readable && content && (content.kind === "text" || content.url))

  const flashCopied = (ok: boolean) => {
    if (!ok) {
      toast.error(_t("changes.copyFailed"))
      return
    }
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }

  const copyContent = async () => {
    if (!content || !readable) return
    try {
      let ok = false
      if (content.kind === "image" && content.url) {
        ok = await writeClipboard({ "image/png": await imageToPng(content.url) })
      } else if (content.kind === "text") {
        ok = await copyTextToClipboard(content.text ?? "")
      }
      flashCopied(ok)
    } catch {
      toast.error(_t("changes.copyFailed"))
    }
  }

  const quote = () => {
    ctx.emit(CONVERSATION_EVENTS.insertIntoComposer, groupId, `@"${path}"`)
    if (layout.maximized) ctx.tabs.setMaximized(false)
    else if (!layout.fits) ctx.tabs.setPeek(false)
  }

  let body: React.ReactNode
  if (error) {
    body = <EmptyState description={_t("machineFile.readError", { reason: error })} />
  } else if (!content) {
    body = null
  } else if (!content.exists) {
    body = <EmptyState description={_t("machineFile.gone")} />
  } else if (content.tooLarge) {
    body = <EmptyState description={_t("machineFile.tooLarge", { size: formatSize(content.size) })} />
  } else if (content.url && content.mime?.startsWith("video/")) {
    body = <VideoPlayer src={content.url} name={name} mime={content.mime} active={active} />
  } else if (content.kind === "image" && content.url) {
    body = (
      <ImageViewer
        src={content.url}
        name={name}
        byteSize={content.size}
        mime={content.mime}
        intrinsicSize={content.text && content.mime === "image/svg+xml" ? svgIntrinsicSize(content.text) : undefined}
        actions={IMAGE_ACTIONS}
        checker
      />
    )
  } else if (content.kind === "text") {
    body = <CodeView text={content.text ?? ""} path={path} focusLine={focusLine} focusKey={focusKey} />
  } else {
    body = <BinaryPreview path={path} content={content} />
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <TabHeader>
        <TabHeaderLead
          icon={<FileTypeIcon name={name} className="size-4 shrink-0" />}
          title={name}
          subtitle={path}
        />
        <TabHeaderSpacer />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <TabHeaderButton label={_t("file.copy")}>
              {copied ? <CheckIcon className="text-success-ink" /> : <CopyIcon />}
            </TabHeaderButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className={MENU_CONTENT_CLASS}>
            <DropdownMenuItem
              disabled={!readable || (content?.kind !== "text" && content?.kind !== "image")}
              onSelect={() => void copyContent()}
            >
              <CopyIcon />
              {_t("file.copyContent")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => void copyTextToClipboard(path).then(flashCopied)}>
              <FolderIcon />
              {_t("file.copyFullPath")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <TabHeaderButton
          label={_t("file.download")}
          disabled={!canDownload}
          onClick={() => content && downloadFileLikeContent(name, content)}
        >
          <DownloadIcon />
        </TabHeaderButton>
        <TabHeaderButton label={_t("file.quoteInChat")} onClick={quote}>
          <MessageSquareQuoteIcon />
        </TabHeaderButton>
      </TabHeader>
      <div aria-label={_t("file.contentOf", { name })} className="min-h-0 flex-1 overflow-auto bg-background">
        {body}
      </div>
    </div>
  )
}
