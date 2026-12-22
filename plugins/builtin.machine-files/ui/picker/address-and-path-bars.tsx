import * as React from "react"
import { ChevronRightIcon, MonitorIcon, RotateCwIcon } from "lucide-react"

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@vantaloom/ui/components/dropdown-menu"
import { cn } from "@vantaloom/ui/lib/utils"

import { baseNameOf, pathSegments } from "../modules/machine-files/api"
import { FolderTypeIcon } from "@vantaloom/plugin-sdk/shared/file-icons"
import { Hint, type HintSide } from "@vantaloom/plugin-sdk/shared/hint"
import { useT } from "@vantaloom/plugin-sdk/shared/i18n"
import { MENU_CONTENT_CLASS } from "@vantaloom/plugin-sdk/shared/menu"

import { NS } from "./i18n"

export const IconButton = React.forwardRef<
  HTMLButtonElement,
  { label: string; narrow?: boolean; hintSide?: HintSide } & Omit<React.ComponentProps<"button">, "aria-label" | "title">
>(function IconButton({ label, narrow, hintSide = "bottom", className, children, ...props }, ref) {
  const open = (props as Record<string, unknown>)["data-state"] === "open"
  return (
    <Hint label={label} side={hintSide} disabled={open}>
      <button
        ref={ref}
        type="button"
        aria-label={label}
        {...props}
        className={cn(
          "vtl-press grid h-7 shrink-0 place-items-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 disabled:pointer-events-none disabled:opacity-35 aria-pressed:bg-muted aria-pressed:text-foreground data-[state=open]:bg-muted data-[state=open]:text-foreground [&_svg]:size-4",
          narrow ? "w-5" : "w-7",
          className
        )}
      >
        {children}
      </button>
    </Hint>
  )
})

export const CommandButton = React.forwardRef<HTMLButtonElement, React.ComponentProps<"button">>(function CommandButton(
  { className, ...props },
  ref
) {
  return (
    <button
      ref={ref}
      type="button"
      {...props}
      className={cn(
        "vtl-press flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-body text-foreground/85 outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 disabled:pointer-events-none disabled:opacity-35 data-[state=open]:bg-muted [&_svg]:size-4",
        className
      )}
    />
  )
})

export function PathField({
  inputRef,
  label,
  value,
  onChange,
  onSubmit,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>
  label: string
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
}) {
  const [faded, setFaded] = React.useState(false)
  const measure = React.useCallback(() => {
    const input = inputRef.current
    if (input) setFaded(input.scrollLeft > 0)
  }, [inputRef])
  React.useLayoutEffect(() => {
    const input = inputRef.current
    if (!input) return
    if (document.activeElement !== input) input.scrollLeft = input.scrollWidth
    measure()
  }, [inputRef, measure, value])
  const mask = faded ? "linear-gradient(to right, transparent, black 2.5rem)" : undefined
  return (
    <label className="flex h-8 min-w-0 flex-1 cursor-text items-center gap-2 rounded-lg border border-border bg-background pl-2.5 focus-within:border-ring/60">
      <span className="shrink-0 text-body text-muted-foreground">{label}</span>
      <span aria-hidden className="h-4 w-px shrink-0 bg-border" />
      <input
        ref={inputRef}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onScroll={measure}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault()
            onSubmit()
          }
        }}
        spellCheck={false}
        aria-label={label}
        style={{ maskImage: mask, WebkitMaskImage: mask }}
        className="h-full min-w-0 flex-1 bg-transparent pr-2.5 text-body text-foreground outline-none"
      />
    </label>
  )
}

export function RecentMenu({
  recent,
  separator,
  rootLabel,
  onPick,
  trigger,
}: {
  recent: readonly string[]
  separator: "\\" | "/"
  rootLabel: string
  onPick: (path: string) => void
  trigger: React.ReactElement
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={recent.length === 0}>
        {trigger}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className={MENU_CONTENT_CLASS}>
        {recent.map((path) => (
          <DropdownMenuItem key={path} onSelect={() => onPick(path)}>
            {path && path !== "/" ? <FolderTypeIcon name={baseNameOf(separator, path, rootLabel)} /> : <MonitorIcon />}
            {baseNameOf(separator, path, rootLabel)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function AddressBar({
  path,
  separator,
  root,
  editing,
  onEditingChange,
  onNavigate,
  onRefresh,
}: {
  path: string
  separator: "\\" | "/"
  root: { path: string; label: string }
  editing: boolean
  onEditingChange: (editing: boolean) => void
  onNavigate: (path: string) => void
  onRefresh: () => void
}) {
  const _t = useT(NS)
  const [draft, setDraft] = React.useState(path)
  const inputRef = React.useRef<HTMLInputElement>(null)
  React.useEffect(() => {
    if (!editing) return
    setDraft(path)
    window.requestAnimationFrame(() => inputRef.current?.select())
  }, [editing, path])
  const segments = pathSegments(separator, path, root.label)
  const trail = separator === "\\" ? [{ label: root.label, path: root.path }, ...segments] : segments
  return (
    <div className="ml-1 flex h-8 min-w-0 flex-1 items-stretch overflow-hidden rounded-lg border border-border bg-background focus-within:border-ring/60">
      {editing ? (
        <input
          ref={inputRef}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => onEditingChange(false)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault()
              onNavigate(draft)
            } else if (event.key === "Escape") {
              event.preventDefault()
              onEditingChange(false)
            }
          }}
          aria-label={_t("address.aria")}
          spellCheck={false}
          className="min-w-0 flex-1 bg-transparent px-2.5 text-body text-foreground outline-none"
        />
      ) : (
        <div
          className="flex min-w-0 flex-1 cursor-text items-center gap-0.5 pl-2"
          onClick={(event) => event.target === event.currentTarget && onEditingChange(true)}
        >
          {separator === "\\" && !path ? (
            <MonitorIcon className="mr-0.5 size-4 shrink-0 text-muted-foreground" />
          ) : (
            <FolderTypeIcon name={baseNameOf(separator, path, root.label)} className="mr-0.5" />
          )}
          {trail.map((segment, index) => (
            <React.Fragment key={segment.path || "root"}>
              {index > 0 ? <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/60" /> : null}
              <button
                type="button"
                onClick={() => onNavigate(segment.path)}
                className={cn(
                  "min-w-0 shrink truncate rounded-md px-1.5 py-0.5 text-body hover:bg-muted",
                  index === trail.length - 1 ? "font-medium text-foreground" : "text-foreground/75"
                )}
              >
                {segment.label}
              </button>
            </React.Fragment>
          ))}
          <span className="h-full min-w-6 flex-1" onClick={() => onEditingChange(true)} />
        </div>
      )}
      <Hint label={_t("cmd.refresh")} side="bottom">
        <button
          type="button"
          aria-label={_t("cmd.refresh")}
          onClick={onRefresh}
          className="grid h-full w-8 shrink-0 place-items-center text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <RotateCwIcon className="size-3.5" />
        </button>
      </Hint>
    </div>
  )
}
