import * as React from "react"
import { CheckIcon, MonitorIcon } from "lucide-react"

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@vantaloom/ui/components/dropdown-menu"
import { cn } from "@vantaloom/ui/lib/utils"
import { CONTEXT_CHIP_CLASS, useComposerMenu } from "@vantaloom/plugin-sdk/plugins/composer/api"
import { useT } from "@vantaloom/plugin-sdk/shared/i18n"

import { NS } from "./i18n"
import {
  CONTEXT_MENU_CONTENT_CLASS,
  CONTEXT_MENU_ITEM_CLASS,
  CONTEXT_SECTION_LABEL_CLASS,
  type MachineOption,
  type ResolvedHost,
} from "./chip-styles"

export function HostSelectorChip({
  hostIds,
  hosts,
  ownerHost,
  hasOwner,
  machineOptions,
  accessibleOptions,
  machinesError,
  hubError,
  lastGoodAtMs,
  onHostsChange,
  onOwnerHostChange,
}: {
  hostIds: string[]
  hosts: ResolvedHost[]
  ownerHost?: ResolvedHost
  hasOwner: boolean
  machineOptions: MachineOption[]
  accessibleOptions: MachineOption[]
  machinesError: string | null
  hubError: string | null
  lastGoodAtMs: number | null
  onHostsChange?: (hosts: string[]) => void
  onOwnerHostChange?: (hostId: string) => void
}) {
  const _t = useT(NS)
  const hostMenu = useComposerMenu()

  const toggleAccessibleHost = React.useCallback(
    (hostId: string) => {
      if (!onHostsChange) return
      onHostsChange(
        hostIds.includes(hostId)
          ? hostIds.filter((id) => id !== hostId)
          : [...hostIds, hostId]
      )
    },
    [hostIds, onHostsChange]
  )

  const hostsEditable = Boolean(onHostsChange)
  const ownerEditable = Boolean(onOwnerHostChange)
  const hostUnselected = !hasOwner && hostIds.length === 0
  const hostLabel = hostUnselected
    ? _t("chip.selectHost")
    : (ownerHost?.name ?? hosts[0]?.name ?? _t("chip.local"))

  const machineStateSuffix = (option: MachineOption) =>
    option.reachable ? "" : option.online ? _t("status.onlineUnreachable") : _t("status.offline")

  const renderStatusDot = (online: boolean | undefined) => (
    <span
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        online === false ? "bg-muted-foreground/40" : "bg-success"
      )}
      aria-hidden
    />
  )

  const renderAccessibleRows = () =>
    accessibleOptions.map((option) => {
      const checked = hostIds.includes(option.id)
      return (
        <DropdownMenuItem
          key={option.id}
          className={CONTEXT_MENU_ITEM_CLASS}
          onSelect={(event) => {
            event.preventDefault()
            toggleAccessibleHost(option.id)
          }}
        >
          {renderStatusDot(option.online)}
          <span className="min-w-0 flex-1 truncate">
            {option.isLocal ? _t("host.localNamed", { name: option.name }) : option.name}
            {machineStateSuffix(option)}
          </span>
          <CheckIcon
            className={cn(
              "size-3.5 stroke-[2] text-foreground",
              checked ? "opacity-100" : "opacity-0"
            )}
          />
        </DropdownMenuItem>
      )
    })

  return (
    <DropdownMenu open={hostMenu.open} onOpenChange={hostMenu.onOpenChange}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            CONTEXT_CHIP_CLASS,
            hostUnselected &&
              "border-foreground/35 text-foreground [&>svg]:text-foreground"
          )}
          aria-label={_t("host.accessible")}
        >
          <MonitorIcon />
          <span className="truncate">{hostLabel}</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        sideOffset={6}
        className={CONTEXT_MENU_CONTENT_CLASS}
        style={{ backgroundImage: "none", backdropFilter: "none" }}
      >
        {machinesError ? (
          <div className="px-2 py-1.5 text-caption leading-relaxed text-destructive">
            {_t("host.fetchFailedPrefix")}
            {machinesError}
            {lastGoodAtMs
              ? _t("host.staleSeconds", {
                  sec: Math.max(1, Math.round((Date.now() - lastGoodAtMs) / 1000)),
                })
              : _t("host.noDataSuffix")}
          </div>
        ) : hubError ? (
          <div className="px-2 py-1.5 text-caption leading-relaxed text-destructive">
            {hubError}
            {_t("host.localOnly")}
          </div>
        ) : null}

        {ownerEditable ? (
          <>
            <div className={CONTEXT_SECTION_LABEL_CLASS}>{_t("host.runLocation")}</div>
            {machineOptions.map((option) => {
              const active = ownerHost ? option.id === ownerHost.id : false
              return (
                <DropdownMenuItem
                  key={option.id}
                  className={CONTEXT_MENU_ITEM_CLASS}
                  disabled={!option.reachable}
                  onSelect={() => onOwnerHostChange?.(option.id)}
                >
                  {renderStatusDot(option.online)}
                  <span className="min-w-0 flex-1 truncate">
                    {option.isLocal ? _t("host.localNamed", { name: option.name }) : option.name}
                    {machineStateSuffix(option)}
                  </span>
                  <CheckIcon
                    className={cn(
                      "size-3.5 stroke-[2] text-foreground",
                      active ? "opacity-100" : "opacity-0"
                    )}
                  />
                </DropdownMenuItem>
              )
            })}
            {accessibleOptions.length > 0 ? (
              <>
                <DropdownMenuSeparator className="my-1" />
                <div className={CONTEXT_SECTION_LABEL_CLASS}>{_t("host.extraAccessible")}</div>
                {renderAccessibleRows()}
              </>
            ) : null}
          </>
        ) : hostsEditable ? (
          <>
            <div className={CONTEXT_SECTION_LABEL_CLASS}>{_t("host.runLocationLocked")}</div>
            <DropdownMenuItem
              className={cn(CONTEXT_MENU_ITEM_CLASS, "opacity-100")}
              onSelect={(event) => event.preventDefault()}
            >
              {renderStatusDot(ownerHost?.online)}
              <span className="min-w-0 flex-1 truncate">
                {ownerHost?.isLocal
                  ? _t("host.localNamed", { name: ownerHost.name })
                  : (ownerHost?.name ?? _t("chip.local"))}
              </span>
              <CheckIcon className="size-3.5 stroke-[2] text-foreground opacity-100" />
            </DropdownMenuItem>
            {accessibleOptions.length > 0 ? (
              <>
                <DropdownMenuSeparator className="my-1" />
                <div className={CONTEXT_SECTION_LABEL_CLASS}>{_t("host.accessible")}</div>
                {renderAccessibleRows()}
              </>
            ) : null}
          </>
        ) : (
          <>
            <div className={CONTEXT_SECTION_LABEL_CLASS}>{_t("host.sessionAccessible")}</div>
            {hosts.map((host) => {
              const active = ownerHost ? host.id === ownerHost.id : host.isLocal
              return (
                <DropdownMenuItem
                  key={host.id}
                  className={CONTEXT_MENU_ITEM_CLASS}
                  onSelect={(event) => event.preventDefault()}
                >
                  {renderStatusDot(host.online)}
                  <span className="min-w-0 flex-1 truncate">
                    {host.isLocal ? _t("host.localNamed", { name: host.name }) : host.name}
                  </span>
                  <CheckIcon
                    className={cn(
                      "size-3.5 stroke-[2] text-foreground",
                      active ? "opacity-100" : "opacity-0"
                    )}
                  />
                </DropdownMenuItem>
              )
            })}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
