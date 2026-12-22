import * as React from "react"

import type { FileContent } from "../modules/workspace-files/api"
import { EmptyState } from "@vantaloom/plugin-sdk/shared/empty-state"
import { t, useT } from "@vantaloom/plugin-sdk/shared/i18n"
import { diffLines } from "@vantaloom/plugin-sdk/shared/line-diff"
import { ImageViewer } from "@vantaloom/plugin-sdk/shared/media/image-viewer"

import type { DiffTabViewerView } from "./diff/diff-types"
import { DiffTabViewer } from "./diff/diff-viewer"
import { NS } from "./i18n"
import { baseName } from "./parts"

/** 图片 → PNG（剪贴板只收 PNG）。 */
export function imageToPng(src: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => {
      const canvas = document.createElement("canvas")
      canvas.width = image.naturalWidth || 1024
      canvas.height = image.naturalHeight || 1024
      canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height)
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error(t(NS, "file.cannotConvertPng")))), "image/png")
    }
    image.onerror = () => reject(new Error(t(NS, "file.cannotReadImage")))
    image.src = src
  })
}

export async function writeClipboard(items: Record<string, Blob>): Promise<boolean> {
  try {
    await navigator.clipboard.write([new ClipboardItem(items)])
    return true
  } catch {
    return false
  }
}

export function downloadFileLikeContent(
  name: string,
  content: { kind: string; text?: string; mime?: string; url?: string }
): void {
  let href: string
  let revoke = false
  if (content.kind === "text") {
    href = URL.createObjectURL(new Blob([content.text ?? ""], { type: content.mime ?? "text/plain;charset=utf-8" }))
    revoke = true
  } else if (content.url) {
    href = content.url
  } else {
    return
  }
  const anchor = document.createElement("a")
  anchor.href = href
  anchor.download = name
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  if (revoke) window.setTimeout(() => URL.revokeObjectURL(href), 1000)
}

export function CompareBody({
  path,
  older,
  newer,
  view,
}: {
  path: string
  older: FileContent
  newer: FileContent
  view: DiffTabViewerView
}) {
  const _t = useT(NS)
  const lines = React.useMemo(
    () => (older.kind === "text" && newer.kind === "text" ? diffLines(older.text ?? "", newer.text ?? "") : undefined),
    [older, newer]
  )
  if (older.kind === "image" && newer.kind === "image" && older.url && newer.url) {
    return (
      <div className="grid min-h-0 flex-1 grid-cols-2 gap-px bg-border">
        {[older, newer].map((content) => (
          <div key={content.versionId} className="min-h-0 min-w-0 bg-background">
            <ImageViewer src={content.url!} name={baseName(path)} byteSize={content.size} mime={content.mime} checker />
          </div>
        ))}
      </div>
    )
  }
  if (!lines) return <EmptyState description={_t("file.binaryNoLineDiff")} />
  if (!lines.some((line) => line.type !== "context")) return <EmptyState description={_t("file.versionsIdentical")} />
  return (
    <div className="flex min-h-0 flex-1">
      <DiffTabViewer file={{ name: baseName(path), path }} lines={lines} view={view} className="h-full border-0" />
    </div>
  )
}
