import { t } from "@vantaloom/plugin-sdk/shared/i18n"

import { NS } from "./i18n"

/** 路径拆成地址栏的一节一节（Windows 从磁盘开始，其余从 / 开始）。 */
export function pathSegments(separator: "\\" | "/", path: string, rootLabel: string): { label: string; path: string }[] {
  if (separator === "\\") {
    if (!path) return []
    const parts = path.split("\\").filter(Boolean)
    const out: { label: string; path: string }[] = []
    let current = ""
    for (const [index, part] of parts.entries()) {
      current = index === 0 ? `${part}\\` : `${current}${current.endsWith("\\") ? "" : "\\"}${part}`
      out.push({ label: index === 0 ? t(NS, "drive.local", { drive: part }) : part, path: current })
    }
    return out
  }
  const parts = path.split("/").filter(Boolean)
  const out = [{ label: rootLabel, path: "/" }]
  let current = ""
  for (const part of parts) {
    current = `${current}/${part}`
    out.push({ label: part, path: current })
  }
  return out
}

/** 上一级（已经是最顶上给 null）。 */
export function parentPath(separator: "\\" | "/", path: string): string | null {
  if (separator === "\\") {
    if (!path) return null
    if (/^[A-Za-z]:\\?$/.test(path)) return ""
    const index = path.lastIndexOf("\\")
    const parent = path.slice(0, index)
    return /^[A-Za-z]:$/.test(parent) ? `${parent}\\` : parent
  }
  if (path === "/") return null
  const index = path.lastIndexOf("/")
  return index <= 0 ? "/" : path.slice(0, index)
}

export function joinPath(separator: "\\" | "/", dir: string, name: string): string {
  if (!dir) return separator === "\\" ? `${name}\\` : `/${name}`
  return dir.endsWith(separator) ? `${dir}${name}` : `${dir}${separator}${name}`
}

/** 路径的最后一节（磁盘根给「本地磁盘 (C:)」）。 */
export function baseNameOf(separator: "\\" | "/", path: string, rootLabel: string): string {
  if (separator === "\\" && /^[A-Za-z]:\\?$/.test(path)) return t(NS, "drive.local", { drive: path.slice(0, 2) })
  if (!path || path === "/") return rootLabel
  return path.split(separator).filter(Boolean).pop() ?? path
}

export function formatSize(size: number | undefined): string {
  if (size === undefined) return ""
  if (size < 1024) return t(NS, "size.bytes", { n: size })
  const kb = Math.ceil(size / 1024)
  return kb < 1024 * 10 ? `${kb.toLocaleString("zh-CN")} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`
}

export function formatModified(time: number | undefined): string {
  if (time === undefined) return ""
  const date = new Date(time)
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${date.getHours()}:${String(date.getMinutes()).padStart(2, "0")}`
}
