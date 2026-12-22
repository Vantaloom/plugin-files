// 文件标签页与「改动」标签页共用的小件：时间、路径、语言。顶栏与顶栏按钮用 shared/tab-header.tsx。

import type { WorkspaceRoot } from "../modules/workspace-files/api"
import { t } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS } from "./i18n"

const pad = (n: number) => String(n).padStart(2, "0")

/** 版本时间：今天 16:42 / 昨天 09:10 / 11月28日 14:03 / 2025年3月2日。 */
export function formatVersionTime(at: number, now = Date.now()): string {
  const date = new Date(at)
  const today = new Date(now)
  const hm = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((dayStart(today) - dayStart(date)) / 86_400_000)
  if (days === 0) return t(NS, "time.today", { hm })
  if (days === 1) return t(NS, "time.yesterday", { hm })
  if (date.getFullYear() === today.getFullYear()) return t(NS, "time.monthDay", { month: date.getMonth() + 1, day: date.getDate(), hm })
  return t(NS, "time.fullDate", { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() })
}

/** 完整时间（悬停提示）：2026-12-01 16:42。 */
export function formatFullTime(at: number): string {
  const d = new Date(at)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1)
export const dirName = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "")

export function fileTabTitle(params?: Readonly<Record<string, unknown>>): string {
  const path = typeof params?.path === "string" ? params.path : ""
  return baseName(path.replace(/\\/g, "/")) || t(NS, "file.title")
}

/** 标签参数里要跳到的行（回复里带行号的文件引用，L68）；nonce 变了再跳一次。 */
export function focusOf(params?: Readonly<Record<string, unknown>>): { line: number; nonce: unknown } | undefined {
  const line = params?.line
  return typeof line === "number" && line > 0 ? { line, nonce: params?.lineNonce } : undefined
}

/** 对话 / 别处给的路径 → 相对工作根、用 `/` 分隔（已经是相对路径的原样）。 */
export function toRootRelative(path: string, root: WorkspaceRoot): string {
  const unix = path.replace(/\\/g, "/").replace(/^\.\//, "")
  const base = root.displayPath.replace(/\\/g, "/").replace(/\/$/, "")
  return unix.toLowerCase().startsWith(`${base.toLowerCase()}/`) ? unix.slice(base.length + 1) : unix
}

/** 工作根里的完整路径（按工作根自己的分隔符）。 */
export function absolutePath(path: string, root: WorkspaceRoot): string {
  const sep = root.displayPath.includes("\\") ? "\\" : "/"
  return `${root.displayPath.replace(/[\\/]$/, "")}${sep}${path.split("/").join(sep)}`
}

const LANGUAGES: Record<string, string> = {
  ts: "ts",
  tsx: "tsx",
  mts: "ts",
  cts: "ts",
  js: "js",
  jsx: "jsx",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  jsonc: "json",
  jsonl: "json",
  css: "css",
  scss: "scss",
  less: "less",
  html: "html",
  xml: "xml",
  svg: "xml",
  md: "md",
  mdx: "md",
  py: "py",
  go: "go",
  mod: "go",
  work: "go",
  proto: "proto",
  rs: "rs",
  zig: "rs",
  yml: "yml",
  yaml: "yaml",
  toml: "toml",
  ini: "ini",
  env: "ini",
  sql: "sql",
  java: "java",
  kt: "kt",
  scala: "scala",
  dart: "dart",
  c: "c",
  h: "c",
  cpp: "cpp",
  hpp: "cpp",
  cs: "cs",
  rb: "rb",
  php: "php",
  lua: "lua",
  swift: "swift",
  vue: "vue",
  svelte: "html",
  sh: "sh",
  bash: "sh",
  zsh: "sh",
  ps1: "powershell",
  psm1: "powershell",
  bat: "batch",
  cmd: "batch",
  dockerfile: "dockerfile",
  mk: "makefile",
  graphql: "graphql",
  gql: "graphql",
  prisma: "prisma",
  tf: "hcl",
}

/** 按扩展名或特殊文件名给代码/Diff 着色用的语言。 */
export function languageOf(path: string): string {
  const name = baseName(path).toLowerCase()
  if (name === "dockerfile" || name.startsWith("dockerfile.")) return "dockerfile"
  if (name === "makefile" || name === "gnumakefile") return "makefile"
  if (name.startsWith(".env")) return "ini"
  const dot = name.lastIndexOf(".")
  return dot > 0 ? (LANGUAGES[name.slice(dot + 1)] ?? "") : ""
}
