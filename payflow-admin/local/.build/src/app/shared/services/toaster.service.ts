import { Injectable } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';

export interface ToastMessage {
  id: string;
  message: string;
  type: 'success' | 'error' | 'warning' | 'info';
  duration?: number;
  autoClose?: boolean;
}

@Injectable({
  providedIn: 'root'
})
export class ToasterService {
  private readonly toasts$ = new BehaviorSubject<ToastMessage[]>([]);
  private toastIdCounter = 0;

  constructor() {}

  /**
   * Get all active toasts
   */
  getToasts(): Observable<ToastMessage[]> {
    return this.toasts$.asObservable();
  }

  /**
   * Show a success toast
   */
  showSuccess(message: string, duration: number = 3000): void {
    this.addToast(message, 'success', duration);
  }

  /**
   * Show an error toast
   */
  showError(message: string, duration: number = 5000): void {
    this.addToast(message, 'error', duration);
  }

  /**
   * Show a warning toast
   */
  showWarning(message: string, duration: number = 4000): void {
    this.addToast(message, 'warning', duration);
  }

  /**
   * Show an info toast
   */
  showInfo(message: string, duration: number = 3000): void {
    this.addToast(message, 'info', duration);
  }

  /**
   * Add a custom toast
   */
  addToast(message: string, type: ToastMessage['type'], duration: number = 3000, autoClose: boolean = true): string {
    const id = `toast-${++this.toastIdCounter}`;
    const toast: ToastMessage = {
      id,
      message,
      type,
      duration,
      autoClose
    };

    const currentToasts = this.toasts$.value;
    this.toasts$.next([...currentToasts, toast]);

    // Auto-remove toast after duration
    if (autoClose) {
      setTimeout(() => {
        this.removeToast(id);
      }, duration);
    }

    return id;
  }

  /**
   * Remove a specific toast
   */
  removeToast(id: string): void {
    const currentToasts = this.toasts$.value;
    const updatedToasts = currentToasts.filter(toast => toast.id !== id);
    this.toasts$.next(updatedToasts);
  }

  /**
   * Clear all toasts
   */
  clearAll(): void {
    this.toasts$.next([]);
  }
}
