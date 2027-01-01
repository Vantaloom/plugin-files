// 机器文件系统（core.machine-files）的公开面：Cordis 服务 `machineFiles`——一台机器上的整个文件系统
// （不是会话的工作区：那个是 workspaceFiles）。选文件 / 选文件夹的弹窗（builtin.file-picker）用它列目录、建文件夹、改名。
// 今天是仿真（mock-service.ts：Windows / Mac / Linux 各一棵假目录树）；接真后端时换一个提供同名服务的插件
// （本机直接读，别的机器经 /v1/remote/<机器>/…）。

import * as React from "react"

import { useManagedPlugins, useWorkbench } from "@vantaloom/workbench-kernel"

export {
  baseNameOf,
  formatModified,
  formatSize,
  joinPath,
  parentPath,
  pathSegments,
} from "../../files/path-helpers"

export const MACHINE_FILES_SERVICE = "machineFiles"

/** 哪台机器：多机互联的机器 id + 系统（GOOS/GOARCH；不给按 Windows）。 */
export interface MachineRef {
  id: string
  os?: string
}

export interface FsEntry {
  name: string
  /** 完整路径（Windows 用 \，其余 /）。 */
  path: string
  kind: "folder" | "file" | "drive"
  /** 修改时间（毫秒）；磁盘没有。 */
  modified?: number
  /** 字节数；文件夹没有。 */
  size?: number
  /** 类型（「文件夹」「Markdown 源文件」「本地磁盘」…）。 */
  type: string
}

/** 左边导航窗格的一项。 */
export interface FsPlace {
  id: string
  label: string
  path: string
  icon: "home" | "desktop" | "downloads" | "documents" | "pictures" | "music" | "videos" | "folder" | "drive" | "apps"
  /** 固定在快速访问里（行尾一枚图钉）。 */
  pinned?: boolean
  /** 分节：top 主文件夹那一节、quick 快速访问、drives 磁盘。节之间一道线。 */
  section: "top" | "quick" | "drives"
}

/** 这台机器上一个文件读来看的结果（只读，工作区以外的文件用：智能体读过的图片、临时目录里的截图）。 */
export interface MachineFileContent {
  exists: boolean
  kind: "text" | "image" | "binary"
  /** kind = text（换行是 \n）；SVG 也带原文。 */
  text?: string
  /** kind = image：能直接放进 <img src> 的地址。 */
  url?: string
  size: number
  mime?: string
  /** 太大没整个送（只有大小）。 */
  tooLarge: boolean
}

export interface MachineFilesService {
  subscribe(listener: () => void): () => void
  /** 路径分隔符：Windows 是 \，其余 /。 */
  separator(machine: MachineRef): "\\" | "/"
  /** 「主文件夹」：打开弹窗默认停在这里。 */
  home(machine: MachineRef): string
  /** 最顶上一级（Windows 是「此电脑」，路径 ""，列出各个磁盘；其余是 /）。 */
  root(machine: MachineRef): { path: string; label: string }
  places(machine: MachineRef): readonly FsPlace[]
  /** 供界面订阅的列表快照，读取中也可能是空数组。不用于判断路径类型。 */
  list(machine: MachineRef, path: string): readonly FsEntry[] | undefined
  /** 等待目录读取完成；路径不是目录或不存在时返回 undefined，读取失败时抛出错误。 */
  loadDirectory(machine: MachineRef, path: string): Promise<readonly FsEntry[] | undefined>
  /** 指定目录是否正在异步读取中。 */
  isDirLoading?(machine: MachineRef, path: string): boolean
  /** 指定目录最近一次读取失败的错误信息（无错误时为 undefined）。 */
  dirError?(machine: MachineRef, path: string): string | undefined
  /** 强制穿透缓存重新扫描指定目录（省略 path 时刷新当前机器全部已缓存目录）。 */
  refresh(machine: MachineRef, path?: string): void
  /** 在 dir 下建一个文件夹（名字被占了就加「 (2)」），给回它。 */
  mkdir(machine: MachineRef, dir: string, name: string): FsEntry
  /** 改名；新名字被占了给 null。 */
  rename(machine: MachineRef, path: string, name: string): FsEntry | null
  /** 读一个文件来看（绝对路径）；读不了时抛出原因。 */
  readFile(machine: MachineRef, path: string): Promise<MachineFileContent>
  /** 用这台机器上的系统默认程序打开一个文件（绝对路径）；不存在或打不开时抛出原因。 */
  openWithSystem(machine: MachineRef, path: string): Promise<void>
  /** 目标机器的文件管理器。无桌面或对端尚未支持定位时返回空值。 */
  fileManager(machine: MachineRef): string
  revealPath(machine: MachineRef, paths: string[]): Promise<void>
}

declare module "cordis" {
  interface Context {
    machineFiles: MachineFilesService
  }
}

// 服务按 ctx 记住一份（Cordis 每次取服务都是新代理，见 workspace-files/api.ts 同名说明）。
export function useMachineFiles(): MachineFilesService {
  const ctx = useWorkbench()
  const plugins = useManagedPlugins()
  return React.useMemo(() => ctx.machineFiles, [ctx, plugins])
}

/** 订阅一个目录的内容（建了文件夹、改了名会刷新）。 */
export function useDirectory(machine: MachineRef, path: string): readonly FsEntry[] | undefined {
  const service = useMachineFiles()
  const subscribe = React.useCallback((listener: () => void) => service.subscribe(listener), [service])
  const get = React.useCallback(() => service.list(machine, path), [service, machine, path])
  return React.useSyncExternalStore(subscribe, get, get)
}

export function useDirectoryLoading(machine: MachineRef, path: string): boolean {
  const service = useMachineFiles()
  const subscribe = React.useCallback((listener: () => void) => service.subscribe(listener), [service])
  const get = React.useCallback(() => service.isDirLoading?.(machine, path) ?? false, [service, machine, path])
  return React.useSyncExternalStore(subscribe, get, get)
}

export function useDirectoryError(machine: MachineRef, path: string): string | undefined {
  const service = useMachineFiles()
  const subscribe = React.useCallback((listener: () => void) => service.subscribe(listener), [service])
  const get = React.useCallback(() => service.dirError?.(machine, path), [service, machine, path])
  return React.useSyncExternalStore(subscribe, get, get)
}
