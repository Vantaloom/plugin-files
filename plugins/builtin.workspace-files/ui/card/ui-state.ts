// 「文件」的显示设置存在后端界面状态 builtin.companion-files / display（L73），跟着用户走；
// 以前在本机 localStorage（vtl.v3.files.display），连上后端时迁一次。纯模块。

import { parseLegacyJson, type UiStateBinding } from "@vantaloom/plugin-sdk/plugins/settings/contract"

export type ChangeMark = "lines" | "letter" | "both"

export interface FilesDisplaySettings {
  /** 文件旁边标变更。 */
  showChanges: boolean
  /** 变更从哪来（贡献列表 FILE_CHANGE_SOURCES 的 id）。 */
  source: string
  /** 标成什么：增减行数（+12 −3）/ 状态字母（M A D）/ 都标。 */
  mark: ChangeMark
  /** 文件夹旁边也标里面合计的增减。 */
  folderTotals: boolean
  /** 展开的文件夹也标合计（不勾 = 只在收着的时候标）。 */
  totalsWhenExpanded: boolean
  /** 只列有变更的文件（和装着它们的文件夹）。 */
  onlyChanged: boolean
  /** 内容多的文件夹限高、在里面滚动。 */
  limitFolders: boolean
  /** 超过多少项算多。 */
  limitThreshold: number
  /** 限高时最多露几行。 */
  limitRows: number
}

export const FILES_DISPLAY_KEY = "display"
const LEGACY_DISPLAY = "vtl.v3.files.display"

export const FILES_DISPLAY_DEFAULTS: FilesDisplaySettings = {
  showChanges: true,
  source: "uncommitted",
  mark: "lines",
  folderTotals: true,
  totalsWhenExpanded: false,
  onlyChanged: false,
  limitFolders: true,
  limitThreshold: 20,
  limitRows: 12,
}

/** 存的值 → 设置：已知的字段按类型取，缺的、形状不对的用默认。 */
export function decodeFilesDisplay(raw: unknown): FilesDisplaySettings {
  if (!raw || typeof raw !== "object") return FILES_DISPLAY_DEFAULTS
  const v = raw as Partial<Record<keyof FilesDisplaySettings, unknown>>
  const d = FILES_DISPLAY_DEFAULTS
  const bool = (x: unknown, fallback: boolean) => (typeof x === "boolean" ? x : fallback)
  const num = (x: unknown, fallback: number) => (typeof x === "number" && Number.isFinite(x) ? x : fallback)
  return {
    showChanges: bool(v.showChanges, d.showChanges),
    source: typeof v.source === "string" && v.source ? v.source : d.source,
    mark: v.mark === "letter" || v.mark === "both" || v.mark === "lines" ? v.mark : d.mark,
    folderTotals: bool(v.folderTotals, d.folderTotals),
    totalsWhenExpanded: bool(v.totalsWhenExpanded, d.totalsWhenExpanded),
    onlyChanged: bool(v.onlyChanged, d.onlyChanged),
    limitFolders: bool(v.limitFolders, d.limitFolders),
    limitThreshold: num(v.limitThreshold, d.limitThreshold),
    limitRows: num(v.limitRows, d.limitRows),
  }
}

export const FILES_UI_STATE: UiStateBinding = {
  namespace: "builtin.companion-files",
  legacy: {
    keys: [LEGACY_DISPLAY],
    read: (get) => {
      const display = parseLegacyJson(get(LEGACY_DISPLAY))
      return display === undefined ? {} : { [FILES_DISPLAY_KEY]: decodeFilesDisplay(display) }
    },
  },
}
