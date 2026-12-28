import * as React from "react"
import {
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  PencilIcon,
  RotateCwIcon,
  StarIcon,
  StarOffIcon,
  TextCursorInputIcon,
} from "lucide-react"

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@vantaloom/ui/components/context-menu"
import { useT } from "@vantaloom/plugin-sdk/shared/i18n"

import { NS } from "./i18n"
import type { MenuId } from "./menu-items"

const ITEMS = {
  open: { icon: FolderOpenIcon, label: "action.open" },
  choose: { icon: CheckIcon, label: "menu.choose" },
  openWithSystem: { icon: ExternalLinkIcon, label: "menu.openWithSystem" },
  openInManager: { icon: ExternalLinkIcon, label: "menu.openInManager" },
  newFolder: { icon: FolderPlusIcon, label: "cmd.newFolder" },
  addFavorite: { icon: StarIcon, label: "favorite.add" },
  removeFavorite: { icon: StarOffIcon, label: "favorite.remove" },
  rename: { icon: PencilIcon, label: "cmd.rename" },
  refresh: { icon: RotateCwIcon, label: "cmd.refresh" },
  copyName: { icon: TextCursorInputIcon, label: "menu.copyName" },
  copyPath: { icon: CopyIcon, label: "menu.copyPath" },
} as const satisfies Record<MenuId, { icon: React.ComponentType; label: string }>

export interface PickerMenu {
  groups: MenuId[][]
  run: (id: MenuId) => void
}

/** 包住一块区域：右键时按点到的元素决定菜单；没有可给的项就不弹。 */
export function PickerContextMenu({
  resolve,
  children,
}: {
  resolve: (element: HTMLElement) => PickerMenu | null
  children: React.ReactElement
}) {
  const _t = useT(NS)
  const [menu, setMenu] = React.useState<PickerMenu | null>(null)
  // 重命名、新建文件夹会出一个名字输入框，它一失焦就提交：等菜单关完、不再抢焦点了再做。
  const afterClose = React.useRef<(() => void) | null>(null)
  return (
    <ContextMenu>
      <ContextMenuTrigger
        asChild
        onContextMenu={(event) => {
          const next = resolve(event.target as HTMLElement)
          if (!next?.groups.length) {
            event.preventDefault()
            return
          }
          afterClose.current = null
          setMenu(next)
        }}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent
        className="min-w-44"
        onCloseAutoFocus={(event) => {
          const action = afterClose.current
          if (!action) return
          afterClose.current = null
          event.preventDefault()
          action()
        }}
      >
        {menu?.groups.map((group, index) => (
          <React.Fragment key={group.join()}>
            {index > 0 ? <ContextMenuSeparator /> : null}
            {group.map((id) => {
              const Icon = ITEMS[id].icon
              return (
                <ContextMenuItem
                  key={id}
                  onSelect={() => {
                    if (id === "rename" || id === "newFolder") afterClose.current = () => menu.run(id)
                    else menu.run(id)
                  }}
                >
                  <Icon />
                  {_t(ITEMS[id].label)}
                </ContextMenuItem>
              )
            })}
          </React.Fragment>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  )
}
