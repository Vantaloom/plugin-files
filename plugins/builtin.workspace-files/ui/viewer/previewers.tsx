// 内置的预览器（贡献列表 FILE_PREVIEWERS）：Markdown（排好版的，可看原文）、图片、SVG / HTML（画出来的，可看原文）、
// 二进制（不能预览，给大小和下载）、其余文本按代码画（兜底，order 最大）。
// 图片与 SVG 用共用的图片查看器（L70，shared/media）：缩放、平移、旋转；下载 / 复制在文件标签的表头，药丸里不再放一份。

import * as React from "react"

import { AgentMarkdown } from "@vantaloom/plugin-sdk/plugins/conversation-flow/api"
import { FileTypeIcon } from "../modules/workspace-files/api"
import { ImageViewer } from "@vantaloom/plugin-sdk/shared/media/image-viewer"
import { VideoPlayer } from "@vantaloom/plugin-sdk/shared/media/video-player"
import { EmptyState } from "@vantaloom/plugin-sdk/shared/empty-state"
import { svgIntrinsicSize } from "@vantaloom/plugin-sdk/shared/media/media-format"

import { CodeView } from "./code-view"
import type { FilePreviewerEntry, FilePreviewProps } from "../modules/file-viewer/extension-points"
import { baseName } from "./parts"
import { useT } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS } from "./i18n"

const extOf = (path: string) => {
  const name = baseName(path).toLowerCase()
  const dot = name.lastIndexOf(".")
  return dot > 0 ? name.slice(dot + 1) : ""
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function MarkdownPreview({ content }: FilePreviewProps) {
  return (
    <div className="mx-auto w-full max-w-3xl px-8 py-6 text-body text-foreground select-text">
      <AgentMarkdown content={content.text ?? ""} />
    </div>
  )
}

function ImagePreview({ path, content }: FilePreviewProps) {
  if (!content.url) return <BinaryPreview path={path} content={content} />
  // 工作区里的 SVG 读来也是图片（带原文）：没写宽高的按 viewBox 给一个显示尺寸。
  const intrinsic = content.text && content.mime === "image/svg+xml" ? svgIntrinsicSize(content.text) : undefined
  return (
    <ImageViewer
      src={content.url}
      name={baseName(path)}
      byteSize={content.size}
      mime={content.mime}
      intrinsicSize={intrinsic}
      checker
    />
  )
}

function SvgPreview({ path, content }: FilePreviewProps) {
  const text = content.text ?? ""
  const src = React.useMemo(() => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`, [text])
  const intrinsic = React.useMemo(() => svgIntrinsicSize(text), [text])
  return (
    <ImageViewer src={src} name={baseName(path)} byteSize={content.size} mime="image/svg+xml" intrinsicSize={intrinsic} checker />
  )
}

export function BinaryPreview({ path, content }: { path: string; content: { size: number } }) {
  const _t = useT(NS)
  return (
    <div className="grid min-h-full place-items-center p-6">
      <div className="flex flex-col items-center gap-3 text-body text-muted-foreground">
        <FileTypeIcon name={baseName(path)} className="size-10" />
        <span>{_t("file.binaryPreviewPrefix")} {formatSize(content.size)}</span>
      </div>
    </div>
  )
}

function VideoPreview({ path, content, active }: FilePreviewProps) {
  const _t = useT(NS)
  if (!content.url) return <EmptyState description={_t("machineFile.tooLarge", { size: formatSize(content.size) })} />
  return <VideoPlayer src={content.url} name={baseName(path)} mime={content.mime} active={active} />
}

function CodePreview({ path, content, focusLine, focusKey }: FilePreviewProps) {
  return <CodeView text={content.text ?? ""} path={path} focusLine={focusLine} focusKey={focusKey} />
}

/**
 * HTML（L68：产物与文件都尽量画出来）：放进沙箱 iframe——能跑页面自己的脚本，但没有同源（拿不到工作台的存储、接口）、
 * 不能弹窗、不能导航顶层（和对话流里的交互视图同一种沙箱）。「显示原文」看源码。
 */
function HtmlPreview({ content }: FilePreviewProps) {
  return <iframe sandbox="allow-scripts" srcDoc={content.text ?? ""} className="block size-full border-0 bg-white" />
}

export const BUILTIN_PREVIEWERS: FilePreviewerEntry[] = [
  {
    id: "markdown",
    order: 10,
    rendered: true,
    match: (path, content) => content.kind === "text" && ["md", "markdown", "mdx"].includes(extOf(path)),
    render: (props) => <MarkdownPreview {...props} />,
  },
  {
    id: "svg",
    order: 20,
    rendered: true,
    fill: true,
    match: (path, content) => content.kind === "text" && extOf(path) === "svg",
    render: (props) => <SvgPreview {...props} />,
  },
  {
    id: "html",
    order: 25,
    rendered: true,
    fill: true,
    match: (path, content) => content.kind === "text" && ["html", "htm"].includes(extOf(path)),
    render: (props) => <HtmlPreview {...props} />,
  },
  {
    id: "image",
    order: 30,
    fill: true,
    match: (_path, content) => content.kind === "image",
    render: (props) => <ImagePreview {...props} />,
  },
  {
    id: "video",
    order: 35,
    fill: true,
    match: (_path, content) => content.kind === "binary" && Boolean(content.mime?.startsWith("video/")),
    render: (props) => <VideoPreview {...props} />,
  },
  {
    id: "binary",
    order: 40,
    match: (_path, content) => content.kind === "binary",
    render: (props) => <BinaryPreview {...props} />,
  },
  {
    id: "code",
    order: 1000,
    match: (_path, content) => content.kind === "text",
    render: (props) => <CodePreview {...props} />,
  },
]
