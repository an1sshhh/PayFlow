import {
  Component,
  Input,
  OnInit,
  OnDestroy,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  ViewChild,
  ElementRef,
  forwardRef,
  CUSTOM_ELEMENTS_SCHEMA,
  input,
  output
} from '@angular/core';

import { FormsModule, ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { Subject } from 'rxjs';

export interface VmsRichTextEditorConfig {
  toolbar?: VmsToolbarConfig;
  placeholder?: string;
  readonly?: boolean;
  theme?: 'light' | 'dark' | 'auto';
  formats?: string[];
  bounds?: string | HTMLElement;
  scrollingContainer?: string | HTMLElement;
  debug?: boolean;
  modules?: any;
  height?: string;
  maxLength?: number;
}

export interface VmsToolbarConfig {
  container?: string[][];
  handlers?: { [key: string]: any };
}

export interface VmsEditorChangeEvent {
  html: string;
  text: string;
  delta: any;
  source: string;
}

export interface VmsEditorSelectionEvent {
  range: any;
  oldRange: any;
  source: string;
}

@Component({
  selector: 'vms-rich-text-editor',
  standalone: true,
  imports: [FormsModule],
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => VmsRichTextEditorComponent),
      multi: true
    }
  ],
  template: `
    <div class="vms-rich-text-editor" [class.vms-rich-text-editor--readonly]="readonly">
      <!-- Custom Toolbar -->
      @if (!config.readonly) {
        <div class="vms-rich-text-editor__toolbar">
          <!-- Formatting Options -->
          <div class="vms-rich-text-editor__toolbar-group">
            <button
              type="button"
              class="vms-rich-text-editor__toolbar-btn"
              [class.active]="isFormatActive('bold')"
              (click)="toggleFormat('bold')"
              [attr.aria-label]="'Bold'"
              title="Bold (Ctrl+B)"
              >
              <strong>B</strong>
            </button>
            <button
              type="button"
              class="vms-rich-text-editor__toolbar-btn"
              [class.active]="isFormatActive('italic')"
              (click)="toggleFormat('italic')"
              [attr.aria-label]="'Italic'"
              title="Italic (Ctrl+I)"
              >
              <em>I</em>
            </button>
            <button
              type="button"
              class="vms-rich-text-editor__toolbar-btn"
              [class.active]="isFormatActive('underline')"
              (click)="toggleFormat('underline')"
              [attr.aria-label]="'Underline'"
              title="Underline (Ctrl+U)"
              >
              <u>U</u>
            </button>
            <button
              type="button"
              class="vms-rich-text-editor__toolbar-btn"
              [class.active]="isFormatActive('strike')"
              (click)="toggleFormat('strike')"
              [attr.aria-label]="'Strikethrough'"
              title="Strikethrough"
              >
              <s>S</s>
            </button>
          </div>
          <div class="vms-rich-text-editor__toolbar-separator"></div>
          <!-- Text Size -->
          <div class="vms-rich-text-editor__toolbar-group">
            <select
              class="vms-rich-text-editor__toolbar-select"
              (change)="changeFormat('size', $event)"
              [attr.aria-label]="'Font size'"
              >
              <option value="">Size</option>
              <option value="small">Small</option>
              <option value="large">Large</option>
              <option value="huge">Huge</option>
            </select>
          </div>
          <div class="vms-rich-text-editor__toolbar-separator"></div>
          <!-- Text Color -->
          <div class="vms-rich-text-editor__toolbar-group">
            <button
              type="button"
              class="vms-rich-text-editor__toolbar-btn vms-rich-text-editor__color-btn"
              [attr.aria-label]="'Text color'"
              title="Text Color"
              (click)="toggleColorPicker('color')"
              >
              A
              <span class="vms-rich-text-editor__color-indicator" [style.background-color]="currentTextColor"></span>
            </button>
            <button
              type="button"
              class="vms-rich-text-editor__toolbar-btn vms-rich-text-editor__color-btn"
              [attr.aria-label]="'Background color'"
              title="Background Color"
              (click)="toggleColorPicker('background')"
              >
              H
              <span class="vms-rich-text-editor__color-indicator" [style.background-color]="currentBackgroundColor"></span>
            </button>
          </div>
          <div class="vms-rich-text-editor__toolbar-separator"></div>
          <!-- Lists -->
          <div class="vms-rich-text-editor__toolbar-group">
            <button
              type="button"
              class="vms-rich-text-editor__toolbar-btn"
              [class.active]="isFormatActive('list', 'ordered')"
              (click)="toggleList('ordered')"
              [attr.aria-label]="'Numbered list'"
              title="Numbered List"
              >
              1.
            </button>
            <button
              type="button"
              class="vms-rich-text-editor__toolbar-btn"
              [class.active]="isFormatActive('list', 'bullet')"
              (click)="toggleList('bullet')"
              [attr.aria-label]="'Bullet list'"
              title="Bullet List"
              >
              •
            </button>
          </div>
          <div class="vms-rich-text-editor__toolbar-separator"></div>
          <!-- Alignment -->
          <div class="vms-rich-text-editor__toolbar-group">
            <button
              type="button"
              class="vms-rich-text-editor__toolbar-btn"
              [class.active]="isFormatActive('align', 'left')"
              (click)="setAlignment('left')"
              [attr.aria-label]="'Align left'"
              title="Align Left"
              >
              ⇤
            </button>
            <button
              type="button"
              class="vms-rich-text-editor__toolbar-btn"
              [class.active]="isFormatActive('align', 'center')"
              (click)="setAlignment('center')"
              [attr.aria-label]="'Align center'"
              title="Align Center"
              >
              ↔
            </button>
            <button
              type="button"
              class="vms-rich-text-editor__toolbar-btn"
              [class.active]="isFormatActive('align', 'right')"
              (click)="setAlignment('right')"
              [attr.aria-label]="'Align right'"
              title="Align Right"
              >
              ⇥
            </button>
            <button
              type="button"
              class="vms-rich-text-editor__toolbar-btn"
              [class.active]="isFormatActive('align', 'justify')"
              (click)="setAlignment('justify')"
              [attr.aria-label]="'Justify'"
              title="Justify"
              >
              ⟷
            </button>
          </div>
          <div class="vms-rich-text-editor__toolbar-separator"></div>
          <!-- Links and Media -->
          <div class="vms-rich-text-editor__toolbar-group">
            <button
              type="button"
              class="vms-rich-text-editor__toolbar-btn"
              (click)="insertLink()"
              [attr.aria-label]="'Insert link'"
              title="Insert Link"
              >
              🔗
            </button>
            <button
              type="button"
              class="vms-rich-text-editor__toolbar-btn"
              (click)="insertImage()"
              [attr.aria-label]="'Insert image'"
              title="Insert Image"
              >
              🖼️
            </button>
          </div>
          <div class="vms-rich-text-editor__toolbar-separator"></div>
          <!-- Code -->
          <div class="vms-rich-text-editor__toolbar-group">
            <button
              type="button"
              class="vms-rich-text-editor__toolbar-btn"
              [class.active]="isFormatActive('code')"
              (click)="toggleFormat('code')"
              [attr.aria-label]="'Inline code'"
              title="Inline Code"
              >
              &lt;/&gt;
            </button>
            <button
              type="button"
              class="vms-rich-text-editor__toolbar-btn"
              [class.active]="isFormatActive('code-block')"
              (click)="toggleFormat('code-block')"
              [attr.aria-label]="'Code block'"
              title="Code Block"
              >
              &#123; &#125;
            </button>
          </div>
          <div class="vms-rich-text-editor__toolbar-separator"></div>
          <!-- Undo/Redo -->
          <div class="vms-rich-text-editor__toolbar-group">
            <button
              type="button"
              class="vms-rich-text-editor__toolbar-btn"
              (click)="undo()"
              [disabled]="!canUndo"
              [attr.aria-label]="'Undo'"
              title="Undo (Ctrl+Z)"
              >
              ↶
            </button>
            <button
              type="button"
              class="vms-rich-text-editor__toolbar-btn"
              (click)="redo()"
              [disabled]="!canRedo"
              [attr.aria-label]="'Redo'"
              title="Redo (Ctrl+Y)"
              >
              ↷
            </button>
          </div>
          <!-- Color Picker -->
          @if (showColorPicker) {
            <div
              class="vms-rich-text-editor__color-picker"
              [style.display]="showColorPicker ? 'block' : 'none'"
              >
              <div class="vms-rich-text-editor__color-grid">
                @for (color of colorPalette; track color) {
                  <div
                    class="vms-rich-text-editor__color-swatch"
                    [style.background-color]="color"
                    (click)="applyColor(color)"
                    [attr.aria-label]="'Apply color ' + color"
                  ></div>
                }
              </div>
              <div class="vms-rich-text-editor__color-actions">
                <button
                  type="button"
                  class="vms-rich-text-editor__color-btn-small"
                  (click)="removeColor()"
                  >
                  Remove Color
                </button>
                <button
                  type="button"
                  class="vms-rich-text-editor__color-btn-small"
                  (click)="closeColorPicker()"
                  >
                  Cancel
                </button>
              </div>
            </div>
          }
        </div>
      }
    
      <!-- Editor Content -->
      <div class="vms-rich-text-editor__content">
        <div
          #editorElement
          class="vms-rich-text-editor__editor"
          [class.vms-rich-text-editor__editor--readonly]="readonly"
          [attr.contenteditable]="!readonly"
          [attr.data-placeholder]="placeholder()"
          [style.height]="config.height || 'auto'"
          [style.min-height]="'200px'"
          (input)="onContentChange($event)"
          (keydown)="onKeyDown($event)"
          (paste)="onPaste($event)"
          (focus)="onFocus($event)"
          (blur)="onBlur($event)"
          (mouseup)="updateToolbarState()"
          (keyup)="updateToolbarState()"
          role="textbox"
          [attr.aria-multiline]="true"
          [attr.aria-label]="'Rich text editor'"
          >
        </div>
      </div>
    
      <!-- Character Count -->
      @if (config.maxLength) {
        <div class="vms-rich-text-editor__footer">
          <div class="vms-rich-text-editor__character-count">
            {{ getCharacterCount() }} / {{ config.maxLength }} characters
          </div>
        </div>
      }
    </div>
    `,
  styleUrl: './vms-rich-text-editor.component.scss'
})
export class VmsRichTextEditorComponent implements OnInit, OnDestroy, ControlValueAccessor {
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (initializeDefaults() merges defaults into this in place.)
  @Input() config: VmsRichTextEditorConfig = {};
  readonly placeholder = input('Start typing...');
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (ControlValueAccessor: setDisabledState() mutates this directly.)
  @Input() readonly = false;

  readonly contentChange = output<VmsEditorChangeEvent>(); //NOSONAR
  readonly selectionChange = output<VmsEditorSelectionEvent>(); //NOSONAR
  readonly focus = output<void>(); //NOSONAR
  readonly blur = output<void>(); //NOSONAR

  @ViewChild('editorElement', { static: true }) editorElement!: ElementRef<HTMLDivElement>;

  value = '';
  showColorPicker = false;
  currentColorType: 'color' | 'background' = 'color';
  currentTextColor = '#000000';
  currentBackgroundColor = 'transparent';
  canUndo = false;
  canRedo = false;

  colorPalette = [
    '#000000', '#e60000', '#ff9900', '#ffff00', '#008a00', '#0066cc', '#9933ff',
    '#ffffff', '#facccc', '#ffebcc', '#ffffcc', '#cce8cc', '#cce0f5', '#ebd6ff',
    '#bbbbbb', '#f06666', '#ffc266', '#ffff66', '#66b266', '#66a3e0', '#c285ff',
    '#888888', '#a10000', '#b26b00', '#b2b200', '#006100', '#0047b2', '#6b24b2',
    '#444444', '#5c0000', '#663d00', '#666600', '#003700', '#002966', '#3d1466'
  ];

  private readonly destroy$ = new Subject<void>();
  private onChange = (value: string) => {}; //NOSONAR
  private onTouched = () => {}; //NOSONAR

  constructor(private readonly cdr: ChangeDetectorRef) {}

  ngOnInit(): void {
    this.initializeDefaults();
    this.setupEventListeners();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  private initializeDefaults(): void {
    this.config = {
      placeholder: 'Start typing...',
      readonly: false,
      theme: 'auto',
      formats: ['bold', 'italic', 'underline', 'strike', 'link', 'image', 'list', 'align', 'code', 'code-block'],
      height: '300px',
      maxLength: undefined,
      ...this.config
    };
  }

  private setupEventListeners(): void {
    // Handle clicks outside color picker
    document.addEventListener('click', (event) => {
      const target = event.target as HTMLElement;
      if (!target.closest('.vms-rich-text-editor__color-picker') && 
          !target.closest('.vms-rich-text-editor__color-btn')) {
        this.closeColorPicker();
      }
    });
  }

  // ControlValueAccessor implementation
  writeValue(value: string): void {
    this.value = value || '';
    if (this.editorElement) {
      this.editorElement.nativeElement.innerHTML = this.value;
    }
    this.cdr.markForCheck();
  }

  registerOnChange(fn: (value: string) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.readonly = isDisabled;
    this.cdr.markForCheck();
  }

  // Content change handling
  onContentChange(event: Event): void {
    const target = event.target as HTMLDivElement;
    const html = target.innerHTML;
    const text = target.textContent ?? '';

    // Check max length
    if (this.config.maxLength && text.length > this.config.maxLength) {
      return;
    }

    this.value = html;
    this.onChange(this.value);

    const changeEvent: VmsEditorChangeEvent = {
      html,
      text,
      delta: null, // Would contain delta for change tracking
      source: 'user'
    };

    this.contentChange.emit(changeEvent);
    this.updateToolbarState();
  }

  onKeyDown(event: KeyboardEvent): void {
    // Handle keyboard shortcuts
    if (event.ctrlKey || event.metaKey) {
      switch (event.key) {
        case 'b':
          event.preventDefault();
          this.toggleFormat('bold');
          break;
        case 'i':
          event.preventDefault();
          this.toggleFormat('italic');
          break;
        case 'u':
          event.preventDefault();
          this.toggleFormat('underline');
          break;
        case 'z':
          event.preventDefault();
          if (event.shiftKey) {
            this.redo();
          } else {
            this.undo();
          }
          break;
        case 'y':
          event.preventDefault();
          this.redo();
          break;
      }
    }

    // Handle max length
    if (this.config.maxLength) {
      const text = this.editorElement.nativeElement.textContent ?? '';
      if (text.length >= this.config.maxLength && !this.isNavigationKey(event)) {
        event.preventDefault();
      }
    }
  }

  private isNavigationKey(event: KeyboardEvent): boolean {
    const navigKeys = ['Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
    return navigKeys.includes(event.key) || event.ctrlKey || event.metaKey;
  }

  onPaste(event: ClipboardEvent): void {
    event.preventDefault();
    
    const clipboardData = event.clipboardData;
    if (!clipboardData) return;

    let pastedData = clipboardData.getData('text/html');
    if (!pastedData) {
      pastedData = clipboardData.getData('text/plain');
    }

    // Clean pasted content
    const cleanedData = this.cleanPastedContent(pastedData);
    
    // Insert at cursor position
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) {
      const range = selection.getRangeAt(0);
      range.deleteContents();
      
      const tempDiv = document.createElement('div');
      tempDiv.innerHTML = cleanedData;
      
      const fragment = document.createDocumentFragment();
      let node;
      while ((node = tempDiv.firstChild)) {
        fragment.appendChild(node);
      }
      
      range.insertNode(fragment);
      
      // Update content
      this.onContentChange({ target: this.editorElement.nativeElement } as any);
    }
  }

  private cleanPastedContent(html: string): string {
    // Remove potentially harmful content and unwanted formatting
    const tempDiv = document.createElement('div');
    tempDiv.innerHTML = html;
    
    // Remove script tags and other potentially harmful elements
    const scripts = tempDiv.querySelectorAll('script, object, embed, iframe');
    scripts.forEach(script => script.remove());
    
    // Clean up attributes
    const allElements = tempDiv.querySelectorAll('*');
    allElements.forEach(element => {
      const allowedAttributes = ['href', 'src', 'alt', 'title'];
      const attributes = Array.from(element.attributes);
      attributes.forEach(attr => {
        if (!allowedAttributes.includes(attr.name)) {
          element.removeAttribute(attr.name);
        }
      });
    });
    
    return tempDiv.innerHTML;
  }

  onFocus(event: FocusEvent): void {
    this.focus.emit();
    this.updateToolbarState();
  }

  onBlur(event: FocusEvent): void {
    this.onTouched();
    this.blur.emit();
  }

  // Formatting methods
  toggleFormat(format: string): void {
    if (this.readonly) return;

    document.execCommand(format, false);  //NOSONAR
    this.updateContent();
    this.updateToolbarState();
  }

  changeFormat(format: string, event: Event): void {
    if (this.readonly) return;

    const target = event.target as HTMLSelectElement;
    const value = target.value;
    
    document.execCommand(format, false, value); //NOSONAR
    this.updateContent();
    this.updateToolbarState();
  }

  toggleList(listType: 'ordered' | 'bullet'): void {
    if (this.readonly) return;

    const command = listType === 'ordered' ? 'insertOrderedList' : 'insertUnorderedList';
    document.execCommand(command, false); //NOSONAR
    this.updateContent();
    this.updateToolbarState();
  }

  setAlignment(align: string): void {
    if (this.readonly) return;

    const commands: { [key: string]: string } = {
      'left': 'justifyLeft',
      'center': 'justifyCenter',
      'right': 'justifyRight',
      'justify': 'justifyFull'
    };

    if (commands[align]) {
      document.execCommand(commands[align], false); //NOSONAR
      this.updateContent();
      this.updateToolbarState();
    }
  }

  insertLink(): void {
    if (this.readonly) return;

    const url = prompt('Enter URL:');
    if (url) {
      document.execCommand('createLink', false, url); //NOSONAR
      this.updateContent(); 
    }
  }

  insertImage(): void {
    if (this.readonly) return;

    const url = prompt('Enter image URL:');
    if (url) {
      document.execCommand('insertImage', false, url); //NOSONAR
      this.updateContent();
    }
  }

  undo(): void {
    if (this.readonly) return;

    document.execCommand('undo', false); //NOSONAR
    this.updateContent();
    this.updateToolbarState();
  }

  redo(): void {
    if (this.readonly) return;

    document.execCommand('redo', false); //NOSONAR
    this.updateContent();
    this.updateToolbarState();
  }

  // Color methods
  toggleColorPicker(type: 'color' | 'background'): void {
    this.currentColorType = type;
    this.showColorPicker = !this.showColorPicker;
    this.cdr.markForCheck();
  }

  applyColor(color: string): void {
    if (this.readonly) return;

    const command = this.currentColorType === 'color' ? 'foreColor' : 'backColor';
    document.execCommand(command, false, color); //NOSONAR
    
    if (this.currentColorType === 'color') {
      this.currentTextColor = color;
    } else {
      this.currentBackgroundColor = color;
    }
    
    this.updateContent();
    this.closeColorPicker();
  }

  removeColor(): void {
    if (this.readonly) return;

    const command = this.currentColorType === 'color' ? 'removeFormat' : 'backColor';
    const value = this.currentColorType === 'color' ? undefined : 'transparent';
     
    document.execCommand(command, false, value); //NOSONAR
    
    if (this.currentColorType === 'color') {
      this.currentTextColor = '#000000';
    } else {
      this.currentBackgroundColor = 'transparent';
    }
    
    this.updateContent();
    this.closeColorPicker();
  }

  closeColorPicker(): void {
    this.showColorPicker = false;
    this.cdr.markForCheck();
  }

  // State checking
  isFormatActive(format: string, value?: string): boolean {
    try {
      if (value) {
        return document.queryCommandValue(format) === value; // NOSONAR
      }
      return document.queryCommandState(format); // NOSONAR
    } catch {
      return false;
    }
  }

  updateToolbarState(): void {
    try {
      this.canUndo = document.queryCommandEnabled('undo'); // NOSONAR
      this.canRedo = document.queryCommandEnabled('redo'); // NOSONAR 
      
      // Update current colors
      const textColor = document.queryCommandValue('foreColor'); // NOSONAR
      const backgroundColor = document.queryCommandValue('backColor'); // NOSONAR
      
      if (textColor && textColor !== 'rgb(0, 0, 0)') {
        this.currentTextColor = this.rgbToHex(textColor);
      }
      
      if (backgroundColor && backgroundColor !== 'rgba(0, 0, 0, 0)' && backgroundColor !== 'transparent') {
        this.currentBackgroundColor = this.rgbToHex(backgroundColor);
      }
      
      this.cdr.markForCheck();
    } catch {
      // Ignore errors from queryCommand methods
    }
  }

  private rgbToHex(rgb: string): string {
    const result = rgb.match(/\d+/g);
    if (result && result.length >= 3) {
      const r = parseInt(result[0]);
      const g = parseInt(result[1]);
      const b = parseInt(result[2]);
      return '#' + ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1);
    }
    return rgb;
  }

  private updateContent(): void {
    const html = this.editorElement.nativeElement.innerHTML;
    this.value = html;
    this.onChange(this.value);
    
    const text = this.editorElement.nativeElement.textContent ?? '';
    const changeEvent: VmsEditorChangeEvent = {
      html,
      text,
      delta: null,
      source: 'api'
    };
    
    this.contentChange.emit(changeEvent);
  }

  // Utility methods
  getCharacterCount(): number {
    return (this.editorElement?.nativeElement?.textContent ?? '').length;
  }

  getContent(): { html: string; text: string } {
    const html = this.editorElement?.nativeElement?.innerHTML ?? '';
    const text = this.editorElement?.nativeElement?.textContent ?? '';
    return { html, text };
  }

  setContent(html: string): void {
    this.writeValue(html);
  }

  focusEditor(): void {
    this.editorElement?.nativeElement?.focus();
  }

  insertHTML(html: string): void {
    if (this.readonly) return;

    document.execCommand('insertHTML', false, html); //NOSONAR
    this.updateContent();
  }

  clearContent(): void {
    if (this.readonly) return;

    this.editorElement.nativeElement.innerHTML = '';
    this.updateContent();
  }
}
