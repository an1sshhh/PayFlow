import { Injectable, signal } from '@angular/core';

export type ToastType = 'success' | 'info' | 'warning' | 'error';

export interface Toast {
  id: number;
  type: ToastType;
  message: string;
  title?: string;
  /** Extra line under the message, e.g. the request id of a failed call. */
  detail?: string;
  /** Milliseconds; 0 keeps the toast until it is dismissed. */
  duration: number;
}

export interface ToastOptions {
  title?: string;
  detail?: string;
  duration?: number;
}

const DEFAULT_DURATIONS: Record<ToastType, number> = {
  success: 4000,
  info: 4000,
  warning: 6000,
  error: 7000,
};
const MAX_VISIBLE = 4;

/**
 * Toast notifications, rendered by the single <pf-snackbar> in the root component.
 * Usage: `this.toaster.success('Refund created')`.
 */
@Injectable({ providedIn: 'root' })
export class ToasterService {
  private readonly items = signal<Toast[]>([]);
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>();
  private nextId = 1;

  /** The toasts currently on screen, oldest first. */
  readonly toasts = this.items.asReadonly();

  success(message: string, options: ToastOptions = {}): number {
    return this.show('success', message, options);
  }

  info(message: string, options: ToastOptions = {}): number {
    return this.show('info', message, options);
  }

  warning(message: string, options: ToastOptions = {}): number {
    return this.show('warning', message, options);
  }

  /** Failures are shown in the amber "attention" style: the panel never uses red. */
  error(message: string, options: ToastOptions = {}): number {
    return this.show('error', message, options);
  }

  show(type: ToastType, message: string, options: ToastOptions = {}): number {
    const duplicate = this.items().find(
      (toast) => toast.type === type && toast.message === message,
    );
    if (duplicate) {
      // The same message is already visible (several calls failing at once): restart its timer.
      this.schedule(duplicate.id, duplicate.duration);
      return duplicate.id;
    }

    const toast: Toast = {
      id: this.nextId++,
      type,
      message,
      title: options.title,
      detail: options.detail,
      duration: options.duration ?? DEFAULT_DURATIONS[type],
    };
    const next = [...this.items(), toast];
    while (next.length > MAX_VISIBLE) {
      const removed = next.shift();
      if (removed) {
        this.clearTimer(removed.id);
      }
    }
    this.items.set(next);
    this.schedule(toast.id, toast.duration);
    return toast.id;
  }

  dismiss(id: number): void {
    this.clearTimer(id);
    this.items.update((toasts) => toasts.filter((toast) => toast.id !== id));
  }

  clear(): void {
    this.timers.forEach((timer) => clearTimeout(timer));
    this.timers.clear();
    this.items.set([]);
  }

  private schedule(id: number, duration: number): void {
    this.clearTimer(id);
    if (duration > 0) {
      this.timers.set(
        id,
        setTimeout(() => this.dismiss(id), duration),
      );
    }
  }

  private clearTimer(id: number): void {
    const timer = this.timers.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.timers.delete(id);
    }
  }
}
