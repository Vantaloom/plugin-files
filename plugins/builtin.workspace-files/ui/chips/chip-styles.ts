// 两枚芯片共用的样式和类型。芯片本身的外观在输入框插件的 CONTEXT_CHIP_CLASS。

export const CONTEXT_ICON_BUTTON_CLASS =
  "flex size-6 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground shadow-xs transition-colors hover:bg-muted/50 [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:stroke-[1.75]"

export const CONTEXT_MENU_CONTENT_CLASS =
  "min-w-52 rounded-2xl border border-border bg-popover p-1 shadow-float"

export const CONTEXT_MENU_ITEM_CLASS =
  "h-[26px] min-h-0 gap-2 rounded-md px-2.5 py-0 text-body font-normal"

export const CONTEXT_SECTION_LABEL_CLASS =
  "px-2.5 pb-0.5 pt-1 text-label text-muted-foreground/70"

export type ResolvedHost = {
  id: string
  name: string
  isLocal: boolean
  online?: boolean
}

export type MachineOption = {
  id: string
  name: string
  isLocal: boolean
  online: boolean
  reachable: boolean
}
