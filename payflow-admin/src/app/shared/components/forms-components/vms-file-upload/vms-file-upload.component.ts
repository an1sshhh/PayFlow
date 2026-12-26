import { Component, ElementRef, input, output, viewChild, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';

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

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-file-upload',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './vms-file-upload.component.html',
  styleUrls: ['./vms-file-upload.component.scss']
})
export class VmsFileUploadComponent {
  readonly fileInput = viewChild.required<ElementRef<HTMLInputElement>>('fileInput');

  readonly multiple = input<boolean>(false);
  readonly accept = input<string>('*/*');
  readonly maxFileSize = input<number>(10 * 1024 * 1024); // 10MB
  readonly maxFiles = input<number>(5);
  readonly disabled = input<boolean>(false);
  readonly dragAndDrop = input<boolean>(true);
  readonly showFileList = input<boolean>(true);
  readonly allowedTypes = input<string[]>([]);
  readonly uploadText = input<string>('Click to upload or drag and drop');
  readonly uploadSubtext = input<string>('SVG, PNG, JPG or GIF (max. 10MB)');

  readonly fileSelect = output<File[]>();
  readonly fileRemove = output<UploadedFile>();
  readonly filesChange = output<UploadedFile[]>();

  files: UploadedFile[] = [];
  isDragOver: boolean = false;

  onFileSelect(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (input.files) {
      this.handleFiles(Array.from(input.files));
    }
  }

  onDragOver(event: DragEvent): void {
    if (!this.dragAndDrop() || this.disabled()) return;
    
    event.preventDefault();
    event.stopPropagation();
    this.isDragOver = true;
  }

  onDragLeave(event: DragEvent): void {
    if (!this.dragAndDrop() || this.disabled()) return;
    
    event.preventDefault();
    event.stopPropagation();
    this.isDragOver = false;
  }

  onDrop(event: DragEvent): void {
    if (!this.dragAndDrop() || this.disabled()) return;
    
    event.preventDefault();
    event.stopPropagation();
    this.isDragOver = false;

    if (event.dataTransfer?.files) {
      this.handleFiles(Array.from(event.dataTransfer.files));
    }
  }

  private handleFiles(fileList: File[]): void {
    const validFiles = fileList.filter(file => this.validateFile(file));
    
    if (!this.multiple()) {
      this.files = [];
    }

    const remainingSlots = this.maxFiles() - this.files.length;
    const filesToAdd = validFiles.slice(0, remainingSlots);

    const uploadedFiles: UploadedFile[] = filesToAdd.map(file => ({
      file,
      id: this.generateFileId(),
      name: file.name,
      size: file.size,
      type: file.type,
      status: 'pending',
      progress: 0
    }));

    this.files = [...this.files, ...uploadedFiles];
    this.fileSelect.emit(filesToAdd);
    this.filesChange.emit(this.files);
  }

  private validateFile(file: File): boolean {
    // Check file size
    if (file.size > this.maxFileSize()) {
      console.warn(`File ${file.name} is too large. Maximum size is ${this.formatFileSize(this.maxFileSize())}`);
      return false;
    }

    // Check file type if allowed types are specified
    if (this.allowedTypes().length > 0) {
      const fileExtension = file.name.split('.').pop()?.toLowerCase();
      const mimeType = file.type.toLowerCase();
      
      const isAllowed = this.allowedTypes().some(type => 
        type.toLowerCase() === fileExtension || 
        type.toLowerCase() === mimeType
      );

      if (!isAllowed) {
        console.warn(`File type ${file.type} is not allowed`);
        return false;
      }
    }

    return true;
  }

  removeFile(file: UploadedFile): void {
    this.files = this.files.filter(f => f.id !== file.id);
    this.fileRemove.emit(file);
    this.filesChange.emit(this.files);
  }

  triggerFileSelect(): void {
    if (!this.disabled()) {
      this.fileInput().nativeElement.click();
    }
  }

  clearFiles(): void {
    this.files = [];
    this.filesChange.emit(this.files);
    const fileInput = this.fileInput();
    if (fileInput) {
      fileInput.nativeElement.value = '';
    }
  }

  formatFileSize(bytes: number): string {
    if (bytes === 0) return '0 Bytes';
    
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  }

  private generateFileId(): string {
    return Math.random().toString(36).substr(2, 9); // NOSONAR
  }

  trackByFileId(index: number, file: UploadedFile): string {
    return file.id;
  }

  getFileIcon(file: UploadedFile): string {
    const type = file.type.toLowerCase();
    
    if (type.includes('image/')) return 'image';
    if (type.includes('video/')) return 'video';
    if (type.includes('audio/')) return 'audio';
    if (type.includes('pdf')) return 'pdf';
    if (type.includes('text/') || type.includes('application/json')) return 'document';
    if (type.includes('zip') || type.includes('rar') || type.includes('7z')) return 'archive';
    
    return 'file';
  }
}
