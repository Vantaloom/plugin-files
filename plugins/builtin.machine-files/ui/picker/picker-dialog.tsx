import * as React from "react"
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  CheckCheckIcon,
  ChevronDownIcon,
  FolderPlusIcon,
  LayoutGridIcon,
  LayoutListIcon,
  ListIcon,
  PanelLeftIcon,
  PanelRightIcon,
  PencilIcon,
  PinIcon,
  RotateCwIcon,
  StarIcon,
  StarOffIcon,
  XIcon,
} from "lucide-react"

import { Button } from "@vantaloom/ui/components/button"
import { Dialog, DialogContent, DialogTitle } from "@vantaloom/ui/components/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuTrigger,
} from "@vantaloom/ui/components/dropdown-menu"
import { cn } from "@vantaloom/ui/lib/utils"

import { MachineTabs } from "@vantaloom/plugin-sdk/plugins/shell/api"
import { EmptyState } from "@vantaloom/plugin-sdk/shared/empty-state"
import { SearchField } from "@vantaloom/plugin-sdk/shared/gallery"
import { Hint } from "@vantaloom/plugin-sdk/shared/hint"
import { useT } from "@vantaloom/plugin-sdk/shared/i18n"
import { OverlayLoadingBar, PanelLoadingState } from "@vantaloom/plugin-sdk/shared/loading-state"
import { Menu, MENU_CONTENT_CLASS } from "@vantaloom/plugin-sdk/shared/menu"

import { AddressBar, CommandButton, IconButton, PathField, RecentMenu } from "./address-and-path-bars"
import type { FilePickerOptions, FilePickerResult } from "@vantaloom/plugin-sdk/shared/file-picker"
import { DetailRow, IconTile, type ItemProps, PlaceGlyph, PreviewPane, SortHeader } from "./entry-views"
import { NS } from "./i18n"
import { normalizePath } from "./path-utils"
import { PickerContextMenu } from "./picker-context-menu"
import type { FilePickerServiceImpl } from "./service"
import { usePickerSession } from "./use-picker-session"

export function FilePickerHost({ service }: { service: FilePickerServiceImpl }) {
  const request = React.useSyncExternalStore(service.subscribe, service.current, service.current)
  const [shown, setShown] = React.useState(request)
  if (request && request !== shown) setShown(request)
  const current = request ?? shown
  return (
    <Dialog open={Boolean(request)} onOpenChange={(open) => (open ? undefined : service.settle(null))}>
      {current ? <PickerContent key={current.id} options={current.options} onDone={service.settle} /> : null}
    </Dialog>
  )
}

function PickerContent({
  options,
  onDone,
}: {
  options: FilePickerOptions
  onDone: (result: FilePickerResult | null) => void
}) {
  const _t = useT(NS)
  const s = usePickerSession(options, onDone)

  return (
    <DialogContent
      hideClose
      aria-describedby={undefined}
      onEscapeKeyDown={(event) => {
        const focused = document.activeElement
        if (focused instanceof HTMLInputElement && focused !== s.pathFieldRef.current && focused.value) {
          event.preventDefault()
        }
      }}
      className="h-[min(42rem,calc(100svh-4rem))] w-[min(66rem,calc(100vw-4rem))] max-w-none gap-0 overflow-hidden rounded-[var(--surface-window-radius)] p-0"
    >
      <div className="flex size-full min-h-0 min-w-0 flex-col bg-sidebar">
        <div className="flex h-12 shrink-0 items-center gap-2 pr-2.5 pl-4">
          <DialogTitle className={cn("shrink-0 truncate text-body font-semibold", s.showNav ? "w-48" : "max-w-48")}>
            {s.title}
          </DialogTitle>
          <div className="flex min-w-0 flex-1 items-center">
            <MachineTabs machines={s.machines} activeId={s.machine.id} onSelect={s.setMachineId} label={_t("machines.aria")} />
          </div>
          <IconButton label={_t("action.close")} onClick={() => onDone(null)}>
            <XIcon />
          </IconButton>
        </div>

        <div className="flex min-h-0 flex-1 gap-1.5 px-2">
          {s.showNav ? (
            <PickerContextMenu resolve={(element) => s.placeMenu(element.closest<HTMLElement>("[data-place-id]")?.dataset.placeId)}>
            <nav aria-label={_t("nav.aria")} className="vtl-scrollbar-hidden flex w-52 shrink-0 flex-col gap-0.5 overflow-y-auto">
              {(["top", "quick", "drives"] as const).map((section, index) => {
                const items = s.places.filter((place) => place.section === section)
                if (items.length === 0) return null
                return (
                  <React.Fragment key={section}>
                    {index > 0 ? <div aria-hidden className="mx-2.5 my-1.5 h-px shrink-0 bg-border" /> : null}
                    {items.map((place) => {
                      const active = place.path === s.tab.path
                      return (
                        <div key={place.id} data-place-id={place.id} className="group relative shrink-0">
                          <Hint label={place.path} side="right">
                            <button
                              type="button"
                              aria-current={active ? "location" : undefined}
                              onClick={() => s.navigate(place.path)}
                              className={cn(
                                "flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-body outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/40",
                                active ? "bg-muted font-medium text-foreground" : "text-foreground/80 hover:bg-foreground/[0.06] hover:text-foreground",
                                place.favorite && "pr-8"
                              )}
                            >
                              <PlaceGlyph place={place} className="size-4" />
                              <span className="min-w-0 flex-1 truncate">{place.label}</span>
                              {place.pinned && !place.favorite ? (
                                <PinIcon aria-label={_t("place.pinned")} className="size-3.5 shrink-0 text-muted-foreground/50" />
                              ) : null}
                            </button>
                          </Hint>
                          {place.favorite ? (
                            <>
                              <StarIcon
                                aria-hidden
                                className="pointer-events-none absolute top-2.25 right-2.5 size-3.5 text-muted-foreground/50 group-focus-within:invisible group-hover:invisible"
                              />
                              <IconButton
                                label={_t("favorite.remove")}
                                hintSide="right"
                                onClick={() => s.removeFavorite(place.id)}
                                className="absolute top-0.5 right-1 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
                              >
                                <StarOffIcon />
                              </IconButton>
                            </>
                          ) : null}
                        </div>
                      )
                    })}
                  </React.Fragment>
                )
              })}
            </nav>
            </PickerContextMenu>
          ) : null}

          <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-background">
            <div className="flex h-11 shrink-0 items-center gap-0.5 px-2">
              <IconButton label={_t("nav.back")} disabled={s.tab.back.length === 0} onClick={s.goBack}>
                <ArrowLeftIcon />
              </IconButton>
              <IconButton label={_t("nav.forward")} disabled={s.tab.forward.length === 0} onClick={s.goForward}>
                <ArrowRightIcon />
              </IconButton>
              <RecentMenu
                recent={s.recent}
                separator={s.separator}
                rootLabel={s.root.label}
                onPick={s.navigate}
                trigger={
                  <IconButton label={_t("nav.recent")} narrow disabled={s.recent.length === 0}>
                    <ChevronDownIcon />
                  </IconButton>
                }
              />
              <IconButton label={_t("nav.up")} disabled={s.up === null} onClick={s.goUp}>
                <ArrowUpIcon />
              </IconButton>
              <AddressBar
                path={s.tab.path}
                separator={s.separator}
                root={s.root}
                editing={s.tab.editingAddress}
                onEditingChange={(editingAddress) => s.update({ editingAddress })}
                onNavigate={(path) => s.navigate(normalizePath(s.separator, path) || s.root.path)}
                onRefresh={s.refreshCurrent}
              />
              <SearchField
                value={s.tab.query}
                onChange={(query) => s.update({ query })}
                placeholder={_t("search.placeholder", { name: s.currentName })}
                className="ml-1 w-56"
              />
            </div>

            <div className="flex h-9 shrink-0 items-center gap-0.5 border-y border-border px-2">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <CommandButton>
                    {_t("cmd.organize")}
                    <ChevronDownIcon className="text-muted-foreground" />
                  </CommandButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className={MENU_CONTENT_CLASS}>
                  <DropdownMenuItem disabled={!s.canCreate} onSelect={s.newFolder}>
                    <FolderPlusIcon />
                    {_t("cmd.newFolder")}
                  </DropdownMenuItem>
                  {s.multiple ? (
                    <DropdownMenuItem
                      disabled={s.visible.length === 0}
                      onSelect={() => s.update({ selected: s.visible.map((entry) => entry.path), typed: null })}
                    >
                      <CheckCheckIcon />
                      {_t("cmd.selectAll")}
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem
                    disabled={!s.renameTarget}
                    onSelect={() => s.renameTarget && s.update({ renaming: s.renameTarget.path })}
                  >
                    <PencilIcon />
                    {_t("cmd.rename")}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuSub>
                    <Menu.SubTrigger icon={LayoutListIcon} label={_t("cmd.layout")} />
                    <DropdownMenuSubContent className={MENU_CONTENT_CLASS}>
                      <Menu.SwitchItem icon={PanelLeftIcon} label={_t("pane.nav")} checked={s.showNav} onCheckedChange={s.setShowNav} />
                      <Menu.SwitchItem icon={PanelRightIcon} label={_t("pane.preview")} checked={s.showPreview} onCheckedChange={s.setShowPreview} />
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={s.refreshCurrent}>
                    <RotateCwIcon />
                    {_t("cmd.refresh")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <CommandButton disabled={!s.canCreate} onClick={s.newFolder}>
                <FolderPlusIcon className="text-muted-foreground" />
                {_t("cmd.newFolder")}
              </CommandButton>
              <CommandButton disabled={!s.canFavorite} onClick={s.toggleFavorite}>
                {s.isFavorite ? <StarOffIcon className="text-muted-foreground" /> : <StarIcon className="text-muted-foreground" />}
                {s.isFavorite ? _t("favorite.remove") : _t("favorite.add")}
              </CommandButton>
              <span className="flex-1" />
              <DropdownMenu onOpenChange={s.setViewMenuOpen}>
                <Hint label={_t("cmd.view")} side="bottom" disabled={s.viewMenuOpen}>
                  <DropdownMenuTrigger asChild>
                    <CommandButton aria-label={_t("cmd.view")} className="px-1.5">
                      {s.view === "details" ? <ListIcon className="text-muted-foreground" /> : <LayoutGridIcon className="text-muted-foreground" />}
                      <ChevronDownIcon className="text-muted-foreground" />
                    </CommandButton>
                  </DropdownMenuTrigger>
                </Hint>
                <DropdownMenuContent align="end" className={MENU_CONTENT_CLASS}>
                  <Menu.ChoiceItem icon={ListIcon} label={_t("view.details")} selected={s.view === "details"} onSelect={() => s.setView("details")} closeOnSelect />
                  <Menu.ChoiceItem icon={LayoutGridIcon} label={_t("view.icons")} selected={s.view === "icons"} onSelect={() => s.setView("icons")} closeOnSelect />
                </DropdownMenuContent>
              </DropdownMenu>
              <IconButton label={_t("pane.preview")} aria-pressed={s.showPreview} onClick={() => s.setShowPreview((v) => !v)}>
                <PanelRightIcon />
              </IconButton>
            </div>

            <div className="flex min-h-0 flex-1">
              <div className="@container relative flex min-w-0 flex-1 flex-col">
                <OverlayLoadingBar active={s.dirLoading && s.visible.length > 0} />
                {s.view === "details" ? (
                  <div className="flex h-8 shrink-0 items-stretch px-1.5 text-label text-muted-foreground">
                    <SortHeader label={_t("col.name")} sortKey="name" sort={s.sort} onSort={s.setSort} className="min-w-0 flex-1 pl-9" />
                    <SortHeader label={_t("col.modified")} sortKey="modified" sort={s.sort} onSort={s.setSort} className="w-36" />
                    <SortHeader label={_t("col.type")} sortKey="type" sort={s.sort} onSort={s.setSort} className="hidden w-40 @xl:flex" />
                    <SortHeader label={_t("col.size")} sortKey="size" sort={s.sort} onSort={s.setSort} className="w-20 justify-end" />
                  </div>
                ) : null}
                <PickerContextMenu resolve={(element) => s.listMenu(element.closest<HTMLElement>("[data-path]")?.dataset.path)}>
                <div
                  role="listbox"
                  aria-label={s.currentName}
                  aria-multiselectable={s.multiple || undefined}
                  tabIndex={0}
                  onKeyDown={s.onListKey}
                  onClick={(event) => {
                    if (event.target === event.currentTarget) s.update({ selected: [], typed: null })
                  }}
                  className={cn(
                    "min-h-0 flex-1 overflow-y-auto outline-none",
                    s.view === "icons" ? "flex flex-wrap content-start gap-1 p-2" : "px-1.5 pb-1.5"
                  )}
                >
                  {s.visible.length === 0 ? (
                    s.dirLoading && !s.tab.query.trim() ? (
                      <PanelLoadingState label={_t("loading.folder")} detail={s.currentName} showBar />
                    ) : s.dirError && !s.tab.query.trim() ? (
                      <div className="flex h-full flex-col items-center justify-center gap-3 p-4 text-center">
                        <span className="text-body text-destructive">{_t("error.readFailed", { message: s.dirError })}</span>
                        <Button variant="outline" size="sm" onClick={s.refreshCurrent}>
                          <RotateCwIcon className="mr-1.5 size-3.5" />
                          {_t("action.retry")}
                        </Button>
                      </div>
                    ) : (
                      <EmptyState
                        compact
                        description={s.tab.query.trim() ? _t("empty.noMatch") : _t("empty.folder")}
                        className="h-full"
                      />
                    )
                  ) : (
                    s.visible.map((entry) => {
                      const props: ItemProps = {
                        entry,
                        selected: s.tab.selected.includes(entry.path),
                        renaming: s.tab.renaming === entry.path,
                        onSelect: (event) => s.select(entry, event),
                        onOpen: () => s.openEntry(entry),
                        onRename: (name) => s.commitRename(entry, name),
                        onCancelRename: () => s.update({ renaming: null }),
                      }
                      return s.view === "details" ? <DetailRow key={entry.path} {...props} /> : <IconTile key={entry.path} {...props} />
                    })
                  )}
                </div>
                </PickerContextMenu>
              </div>
              {s.showPreview ? <PreviewPane entries={s.selectedEntries} /> : null}
            </div>
          </div>
        </div>

        <div className="flex h-14 shrink-0 items-center gap-2 px-3">
          <PathField
            inputRef={s.pathFieldRef}
            label={s.folderMode ? _t("field.folder") : _t("field.file")}
            value={s.pathText}
            onChange={(typed) => s.update({ typed })}
            onSubmit={s.confirm}
          />
          {s.folderMode ? null : (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="flex h-8 w-48 shrink-0 items-center justify-between gap-2 rounded-lg border border-border bg-background px-2.5 text-left text-body text-foreground outline-none focus-visible:border-ring/60 data-[state=open]:border-ring/60"
                >
                  <span className="truncate">{s.filter.label}</span>
                  <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className={MENU_CONTENT_CLASS}>
                {s.filters.map((item, index) => (
                  <Menu.ChoiceItem
                    key={item.label}
                    label={item.label}
                    selected={index === s.filterIndex}
                    onSelect={() => s.setFilterIndex(index)}
                    closeOnSelect
                  />
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <Button variant="outline" className="w-20 shrink-0" onClick={() => onDone(null)}>
            {_t("action.cancel")}
          </Button>
          <Button className="w-20 shrink-0" disabled={!s.canConfirm} onClick={s.confirm}>
            {options.okLabel ?? _t("action.open")}
          </Button>
        </div>
      </div>
    </DialogContent>
  )
}
