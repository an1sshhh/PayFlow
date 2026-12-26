import { Injectable, TemplateRef, Type } from '@angular/core';
import { MatDialog, MatDialogConfig, MatDialogRef } from '@angular/material/dialog';

@Injectable({
  providedIn: 'root',
})
export class DialogService {
  constructor(private readonly dialog: MatDialog) {}

  open<T extends object>(
    content: Type<T> | TemplateRef<any>,
    inputs: Partial<T> = {},
    config?: MatDialogConfig
  ) {
    const isTemplateRef = content instanceof TemplateRef;

    // Apply default config if not provided or missing specific fields
    const finalConfig: MatDialogConfig = {
      width: '400px',
      backdropClass: 'lms-custom-glass-backdrop',
      ...config, // override defaults if user passed config
    };

    const dialogRef: MatDialogRef<any> = this.dialog.open(content as any, finalConfig);

    // Only assign inputs if it's a component
    if (!isTemplateRef && dialogRef.componentInstance) {
      Object.assign(dialogRef.componentInstance, inputs);
    }

    return dialogRef
  }
}