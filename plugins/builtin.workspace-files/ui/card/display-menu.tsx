// 「文件」搜索框旁边的显示设置（2026-12-01 用户定：它不是筛选，是调显示）。照工作台下拉菜单规范写（shared/menu.tsx、
// docs/ui-standards.md「下拉菜单与右键菜单」）：两节「变更」「文件夹」；是 / 否的设置是右边开关；几选一的设置收进子菜单，
// 触发项写当前值；一项一行、不放副标题（来源的说明在悬停提示里）。

import {
  DiffIcon,
  FolderOpenIcon,
  GitCompareIcon,
  HashIcon,
  ListCollapseIcon,
  ListFilterIcon,
  Rows3Icon,
  SigmaIcon,
  SlidersHorizontalIcon,
  TagIcon,
} from "lucide-react"

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@vantaloom/ui/components/dropdown-menu"
import { useContributions } from "@vantaloom/workbench-kernel"
import { HeaderIconButton } from "@vantaloom/plugin-sdk/plugins/sidebar/api"
import { Menu, MENU_CONTENT_CLASS, type MenuChoiceOption } from "@vantaloom/plugin-sdk/shared/menu"

import { type ChangeMark, FILES_DISPLAY_DEFAULTS, useFilesDisplay } from "./display-settings"
import { FILE_CHANGE_SOURCES, type FileChangeSourceEntry } from "../modules/workspace-files/extension-points"
import { useT, useTranslateLabel } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS } from "./i18n"

export function FilesDisplayMenu() {
  const _t = useT(NS)
  const translateLabel = useTranslateLabel()
  const [settings, update] = useFilesDisplay()
  const sources = useContributions<FileChangeSourceEntry>(FILE_CHANGE_SOURCES)
  const changesOff = !settings.showChanges
  const isDefault = JSON.stringify(settings) === JSON.stringify(FILES_DISPLAY_DEFAULTS)
  const MARKS: MenuChoiceOption<ChangeMark>[] = [
    { value: "lines", label: _t("display.diffStat") },
    { value: "letter", label: _t("display.statusLetter") },
    { value: "both", label: _t("display.both") },
  ]
  const THRESHOLDS: MenuChoiceOption[] = [20, 50, 100].map((n) => ({ value: String(n), label: _t("display.itemsCount", { count: n }) }))
  const ROWS: MenuChoiceOption[] = [8, 12, 20].map((n) => ({ value: String(n), label: _t("display.rowsCount", { count: n }) }))
  const sourceOptions: MenuChoiceOption[] = sources.map((source) => ({
    value: source.id,
    label: translateLabel(source.label),
    icon: source.icon,
    title: source.description && translateLabel(source.description),
  }))
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <HeaderIconButton label={_t("display.title")} className={isDefault ? undefined : "text-info-ink"}>
          <SlidersHorizontalIcon />
        </HeaderIconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className={MENU_CONTENT_CLASS}>
        <Menu.SectionLabel action={{ label: _t("display.reset"), disabled: isDefault, onClick: () => update(FILES_DISPLAY_DEFAULTS) }}>
          {_t("display.changes")}</Menu.SectionLabel>
        <Menu.SwitchItem
          icon={DiffIcon}
          label={_t("display.showChanges")}
          checked={settings.showChanges}
          onCheckedChange={(showChanges) => update({ showChanges })}
        />
        <Menu.ChoiceSub
          icon={GitCompareIcon}
          label={_t("display.source")}
          options={sourceOptions}
          value={settings.source}
          defaultValue={FILES_DISPLAY_DEFAULTS.source}
          disabled={changesOff}
          onChange={(source) => update({ source })}
        />
        <Menu.ChoiceSub
          icon={TagIcon}
          label={_t("display.badge")}
          options={MARKS}
          value={settings.mark}
          defaultValue={FILES_DISPLAY_DEFAULTS.mark}
          disabled={changesOff}
          onChange={(mark) => update({ mark })}
        />
        <Menu.SwitchItem
          icon={ListFilterIcon}
          label={_t("display.onlyChanged")}
          checked={settings.onlyChanged}
          disabled={changesOff}
          onCheckedChange={(onlyChanged) => update({ onlyChanged })}
        />

        <DropdownMenuSeparator />
        <Menu.SectionLabel>{_t("display.folders")}</Menu.SectionLabel>
        <Menu.SwitchItem
          icon={SigmaIcon}
          label={_t("display.folderTotals")}
          checked={settings.folderTotals}
          disabled={changesOff}
          onCheckedChange={(folderTotals) => update({ folderTotals })}
        />
        <Menu.SwitchItem
          icon={FolderOpenIcon}
          label={_t("display.showWhenExpanded")}
          checked={settings.totalsWhenExpanded}
          disabled={changesOff || !settings.folderTotals}
          onCheckedChange={(totalsWhenExpanded) => update({ totalsWhenExpanded })}
        />
        <Menu.SwitchItem
          icon={ListCollapseIcon}
          label={_t("display.limitScroll")}
          checked={settings.limitFolders}
          onCheckedChange={(limitFolders) => update({ limitFolders })}
        />
        <Menu.ChoiceSub
          icon={HashIcon}
          label={_t("display.threshold")}
          options={THRESHOLDS}
          value={String(settings.limitThreshold)}
          defaultValue={String(FILES_DISPLAY_DEFAULTS.limitThreshold)}
          disabled={!settings.limitFolders}
          onChange={(value) => update({ limitThreshold: Number(value) })}
        />
        <Menu.ChoiceSub
          icon={Rows3Icon}
          label={_t("display.maxRows")}
          options={ROWS}
          value={String(settings.limitRows)}
          defaultValue={String(FILES_DISPLAY_DEFAULTS.limitRows)}
          disabled={!settings.limitFolders}
          onChange={(value) => update({ limitRows: Number(value) })}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
