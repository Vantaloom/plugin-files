// 「文件」的显示设置（搜索框旁边那个按钮）：要不要标变更、变更从哪来、怎么标、文件夹显示合计的方式、内容多的文件夹
// 限高。所有会话共用一份，存在后端界面状态（ui-state.ts，L73），跟着用户走。

import * as React from "react"

import { useUiState } from "@vantaloom/plugin-sdk/plugins/settings/api"

import { decodeFilesDisplay, FILES_DISPLAY_KEY, FILES_UI_STATE, type FilesDisplaySettings } from "./ui-state"

export { type ChangeMark, FILES_DISPLAY_DEFAULTS, type FilesDisplaySettings } from "./ui-state"

export function useFilesDisplay(): [FilesDisplaySettings, (patch: Partial<FilesDisplaySettings>) => void] {
  const [settings, set] = useUiState(FILES_UI_STATE, FILES_DISPLAY_KEY, decodeFilesDisplay)
  const update = React.useCallback((patch: Partial<FilesDisplaySettings>) => set((prev) => ({ ...prev, ...patch })), [set])
  return [settings, update]
}
