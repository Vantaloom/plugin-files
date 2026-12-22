// filePicker 服务：一次只挂一个请求，弹窗（picker-dialog.tsx）订阅它、选完调 settle。

import { type Context, Service } from "@vantaloom/workbench-kernel"

import {
  FILE_PICKER_SERVICE,
  type FilePickerOptions,
  type FilePickerResult,
  type FilePickerService,
} from "@vantaloom/plugin-sdk/shared/file-picker"

export interface PickerRequest {
  id: number
  options: FilePickerOptions
}

export class FilePickerServiceImpl extends Service implements FilePickerService {
  static provide = FILE_PICKER_SERVICE

  private request: PickerRequest | null = null
  private resolver: ((result: FilePickerResult | null) => void) | null = null
  private listeners = new Set<() => void>()
  private seq = 0

  constructor(ctx: Context) {
    super(ctx, FILE_PICKER_SERVICE)
    ctx.effect(() => () => this.settle(null), "filePicker.dispose")
  }

  open = (options: FilePickerOptions): Promise<FilePickerResult | null> => {
    this.settle(null)
    this.request = { id: ++this.seq, options }
    this.emit()
    return new Promise((resolve) => {
      this.resolver = resolve
    })
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  current = (): PickerRequest | null => this.request

  settle = (result: FilePickerResult | null): void => {
    const resolve = this.resolver
    this.resolver = null
    if (this.request) {
      this.request = null
      this.emit()
    }
    resolve?.(result)
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener()
  }
}
