import { TitleCasePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, HostAttributeToken, inject, input, output, signal, viewChild } from '@angular/core';
import { PfIconComponent } from '../icon/icon.component';

export interface UploadedFile {
  file: File;
  id: string;
  name: string;
  size: number;
  type: string;
  status: 'pending' | 'uploading' | 'success' | 'error';
  progress: number;
  url?: string;
  error?: string;
}

let nextId = 0;

/**
 * Picks files, by browsing or dropping. It does not upload: the page gets the files.
 *
 *   <pf-file-upload [accept]="'.png,.jpg'" uploadSubtext="PNG or JPG, up to 10 MB" (filesChange)="onFiles($event)" />
 */
@Component({
  selector: 'pf-file-upload',
  standalone: true,
  imports: [PfIconComponent, TitleCasePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './file-upload.component.html',
  styleUrl: './file-upload.component.scss',
})
export class PfFileUploadComponent {
  readonly multiple = input<boolean>(false);
  /** Limits the browse dialog only. A dropped file can be of any type unless allowedTypes is set. */
  readonly accept = input<string>('*/*');
  /** Bytes. */
  readonly maxFileSize = input<number>(10 * 1024 * 1024);
  readonly maxFiles = input<number>(5);
  readonly disabled = input<boolean>(false);
  readonly dragAndDrop = input<boolean>(true);
  readonly showFileList = input<boolean>(true);
  /** Extensions or MIME types. */
  readonly allowedTypes = input<string[]>([]);
  readonly uploadText = input<string>('Click to upload or drag and drop');
  readonly uploadSubtext = input<string>('SVG, PNG, JPG or GIF (max. 10MB)');

  readonly fileSelect = output<File[]>();
  readonly fileRemove = output<UploadedFile>();
  readonly filesChange = output<UploadedFile[]>();

  private readonly fileInput = viewChild.required<ElementRef<HTMLInputElement>>('fileInput');
  private readonly current = signal<UploadedFile[]>([]);
  protected readonly rejected = signal<string[]>([]);
  protected readonly isDragOver = signal(false);
  protected readonly describedBy = inject(new HostAttributeToken('aria-describedby'), { optional: true });

  get files(): UploadedFile[] {
    return this.current();
  }

  triggerFileSelect(): void {
    if (!this.disabled()) this.fileInput().nativeElement.click();
  }

  removeFile(file: UploadedFile): void {
    this.current.update(files => files.filter(other => other.id !== file.id));
    this.fileRemove.emit(file);
    this.filesChange.emit(this.files);
  }

  clearFiles(): void {
    this.current.set([]);
    this.filesChange.emit(this.files);
  }

  protected onPick(event: Event): void {
    const target = event.target as HTMLInputElement;
    const files = Array.from(target.files ?? []);
    // Otherwise picking the same file again, after removing it, does nothing.
    target.value = '';
    this.take(files);
  }

  protected onDrag(event: DragEvent, over: boolean): void {
    if (!this.takesDrops()) return;
    event.preventDefault();
    event.stopPropagation();
    this.isDragOver.set(over);
  }

  protected onDrop(event: DragEvent): void {
    if (!this.takesDrops()) return;
    this.onDrag(event, false);
    if (event.dataTransfer?.files) this.take(Array.from(event.dataTransfer.files));
  }

  protected size(bytes: number): string {
    if (!bytes) return '0 bytes';
    const units = ['bytes', 'KB', 'MB', 'GB'];
    const unit = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    return `${parseFloat((bytes / 1024 ** unit).toFixed(1))} ${units[unit]}`;
  }

  private takesDrops(): boolean {
    return this.dragAndDrop() && !this.disabled();
  }

  private take(picked: File[]): void {
    const problems = picked.map(file => this.problem(file));
    this.rejected.set(problems.filter(problem => !!problem) as string[]);

    const kept = this.multiple() ? this.files : [];
    const added = picked.filter((_, index) => !problems[index]).slice(0, Math.max(this.maxFiles() - kept.length, 0));
    this.current.set([
      ...kept,
      ...added.map<UploadedFile>(file => ({
        file,
        id: `pf-file-${++nextId}`,
        name: file.name,
        size: file.size,
        type: file.type,
        status: 'pending',
        progress: 0,
      })),
    ]);
    this.fileSelect.emit(added);
    this.filesChange.emit(this.files);
  }

  private problem(file: File): string | null {
    if (file.size > this.maxFileSize()) return `${file.name} is larger than ${this.size(this.maxFileSize())}.`;
    const allowed = this.allowedTypes().map(type => type.toLowerCase());
    const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
    if (allowed.length && !allowed.includes(extension) && !allowed.includes(file.type.toLowerCase())) {
      return `${file.name} is not an accepted file type.`;
    }
    return null;
  }
}
