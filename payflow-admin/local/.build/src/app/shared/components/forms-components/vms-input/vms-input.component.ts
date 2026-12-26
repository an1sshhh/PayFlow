import { Component, Input, forwardRef, ElementRef, Renderer2, AfterViewInit, input, output, viewChild, ChangeDetectionStrategy, ChangeDetectorRef, inject } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR, FormsModule } from '@angular/forms';
import { CommonModule } from '@angular/common';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-input',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './vms-input.component.html',
  styleUrls: ['./vms-input.component.scss'],
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => VmsInputComponent),
      multi: true
    }
  ]
})
export class VmsInputComponent implements ControlValueAccessor, AfterViewInit {
  private static idCounter = 0;

  readonly type = input<'text' | 'number' | 'email' | 'password' | 'url' | 'time'>('text');
  readonly label = input<string>('');
  readonly placeholder = input<string>('');
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (ControlValueAccessor: value is mutated internally via writeValue()
  //  and while the user types, so it cannot be a read-only signal input.)
  @Input() value: string | number = '';
  readonly required = input<boolean>(false);
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (ControlValueAccessor: disabled is mutated internally via setDisabledState().)
  @Input() disabled: boolean = false;
  readonly readonly = input<boolean>(false);
  readonly maxLength = input<number | null>(null);
  readonly max = input<number | null>(null);
  readonly errorMessage = input<string>('');
  readonly inputStyles = input<{
    [key: string]: string;
}>({});
  readonly labelStyles = input<{
    [key: string]: string;
}>({});
  readonly inputClass = input<string>('');
  readonly labelClass = input<string>('');
  readonly autocomplete = input<string>('off');
  readonly name = input<string>('');
  readonly digitOnly = input<boolean>(false);
  // Opt-in: normalise "007" -> "7" while typing. Only meaningful alongside digitOnly.
  // Off by default because some digitOnly fields (e.g. card BIN ranges) are
  // fixed-width identifiers where a leading zero is significant.
  readonly stripLeadingZeros = input<boolean>(false);
  // Opt-in hard ceiling for digitOnly fields: an edit that would push the value
  // above this is rejected outright and the last accepted value is kept, so the
  // field simply stops accepting input at the cap. Distinct from `max`, which
  // resets the field to 0 and only applies to non-digitOnly number inputs.
  readonly maxValue = input<number | null>(null);
  readonly debounceTime = input<number>(0); // Debounce time in milliseconds
  readonly rightText = input<string>(''); // Dynamic text to display on the right inside input
  readonly rightTextStyles = input<{
    [key: string]: string;
}>({}); // Styles for right text
  readonly rightTextClass = input<string>(''); // CSS class for right text
  readonly isLoading = input<boolean>(false); // Show loading spinner on the right
  readonly width = input<string>('350px'); // Dynamic width with default value
  readonly enableValidation = input<boolean>(false); // Enable XSS and input validation
  readonly customValidationPatterns = input<string[]>([]); // Custom regex patterns to block
  readonly allowHTML = input<boolean>(false); // Allow safe HTML tags (sanitized)
  readonly validationErrorMessage = input<string>('Invalid input detected. Please remove special characters or scripts.'); // Custom validation error message

  readonly inputRef = viewChild.required<ElementRef<HTMLInputElement>>('innerInput');

  // Validation state
  validationError: string = '';
  private lastValidValue: string | number = '';

  readonly valueChange = output<string | number>();
  readonly debouncedValueChange = output<string | number>(); // New debounced event
  readonly inputBlur = output<Event>();
  readonly inputFocus = output<Event>();
  readonly inputKeydown = output<KeyboardEvent>();
  readonly inputPaste = output<ClipboardEvent>();
  readonly validationErrorEvent = output<string>(); // Emit validation errors for toast notification

  // Generate unique ID for accessibility
  inputId = `vms-input-${++VmsInputComponent.idCounter}-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`; // NOSONAR

  private onChange = (value: any) => { };
  private onTouched = () => { };
  private debounceTimer: any = null;

  private readonly cdr = inject(ChangeDetectorRef);

  constructor(private readonly renderer: Renderer2) {}

  /**
   * Validates input against XSS and malicious patterns
   * @param value - The input value to validate
   * @returns Object with isValid boolean and error message if invalid
   */
  private validateInput(value: string): { isValid: boolean; error: string } {
    if (!this.enableValidation()) {
      return { isValid: true, error: '' };
    }

    // Convert to string for validation
    const stringValue = String(value);

    // Check maximum length (400 characters)
    if (stringValue.length > 400) {
      return { 
        isValid: false, 
        error: this.validationErrorMessage() || 'Input exceeds maximum length of 400 characters.' 
      };
    }

    // Default regex validation for common fields (name, desc, address, bio, etc.)
    // Allows: letters, numbers, spaces, and safe punctuation
    // Blocks: dangerous characters like < > { } [ ] and script-related chars
    const safeInputPattern = /^[a-zA-Z0-9\s.,!?'"\/@#$%&*()\-_+=:;\n\r]*$/;
    
    if (!safeInputPattern.test(stringValue)) {
      return { 
        isValid: false, 
        error: this.validationErrorMessage() || 'Input contains invalid characters. Please remove special characters like < > { } [ ].' 
      };
    }

    // XSS patterns to detect
    const xssPatterns = [
      // Script tags
      /<script[^>]*>.*?<\/script>/gi,
      /<script[^>]*>/gi,
      // Event handlers
      /on\w+\s*=\s*["'][^"']*["']/gi,
      /on\w+\s*=\s*[^\s>]*/gi,
      // JavaScript protocol
      /javascript:/gi,
      // Data URI with script
      /data:text\/html/gi,
      // Iframe tags
      /<iframe[^>]*>.*?<\/iframe>/gi,
      /<iframe[^>]*>/gi,
      // Object and embed tags
      /<object[^>]*>.*?<\/object>/gi,
      /<embed[^>]*>/gi,
      // Style with expression
      /style\s*=\s*["'][^"']*expression\s*\(/gi,
      // Import statements
      /@import/gi,
      // Meta refresh
      /<meta[^>]*http-equiv[^>]*refresh/gi,
      // Base64 encoded scripts
      /base64,[^\s]*script/gi,
      // SVG with script
      /<svg[^>]*>.*?<script/gi,
      // IMG with onerror
      /<img[^>]*onerror/gi,
      // Body tag with onload
      /<body[^>]*onload/gi,
      // Link with href javascript
      /<link[^>]*href[^>]*javascript:/gi,
      // Form with action javascript
      /<form[^>]*action[^>]*javascript:/gi,
      // Input with onfocus
      /<input[^>]*on\w+/gi,
      // HTML comment with script
      /<!--.*?script.*?-->/gi,
      // CDATA with script
      /<!\[CDATA\[.*?script.*?\]\]>/gi
    ];

    // Check against XSS patterns
    for (const pattern of xssPatterns) {
      if (pattern.test(stringValue)) {
        return { 
          isValid: false, 
          error: this.validationErrorMessage() || 'Potentially malicious content detected. Scripts and event handlers are not allowed.' 
        };
      }
    }

    // Check custom validation patterns if provided
    if (this.customValidationPatterns() && this.customValidationPatterns().length > 0) {
      for (const customPattern of this.customValidationPatterns()) {
        try {
          const regex = new RegExp(customPattern, 'gi');
          if (regex.test(stringValue)) {
            return { 
              isValid: false, 
              error: this.validationErrorMessage() || 'Input contains forbidden characters or patterns.' 
            };
          }
        } catch (e) {
          console.error('Invalid custom validation pattern:', customPattern, e);
        }
      }
    }

    // Additional checks for common XSS vectors
    const dangerousChars = ['<script', '</script', 'javascript:', 'onerror=', 'onload=', 'onclick=', 
                            'onmouseover=', 'onfocus=', 'onblur=', 'eval(', 'expression('];
    
    const lowerValue = stringValue.toLowerCase();
    for (const dangerChar of dangerousChars) {
      if (lowerValue.includes(dangerChar.toLowerCase())) {
        return { 
          isValid: false, 
          error: this.validationErrorMessage() || `Forbidden content detected: "${dangerChar}". Please remove it.` 
        };
      }
    }

    return { isValid: true, error: '' };
  }

  private emitDebouncedValue(value: string | number): void {
    if (this.debounceTime() > 0) {
      // Clear existing timer
      if (this.debounceTimer) {
        clearTimeout(this.debounceTimer);
      }

      // Set new timer
      this.debounceTimer = setTimeout(() => {
        this.debouncedValueChange.emit(value);
      }, this.debounceTime());
    } else {
      // If no debounce time, emit immediately
      this.debouncedValueChange.emit(value);
    }
  }

  ngAfterViewInit() {
    const inputRef = this.inputRef();
    if (this.digitOnly() && inputRef) {
      this.renderer.listen(inputRef.nativeElement, 'input', (event: any) => {
        const target = event.target as HTMLInputElement;
        const val = target.value;
        let cleanValue = val.replace(/\D+/g, '');

        // Collapse leading zeros, keeping a single '0' if that is all there is
        if (this.stripLeadingZeros() && cleanValue.length > 1) {
          cleanValue = cleanValue.replace(/^0+/, '') || '0';
        }

        // Reject an edit that would exceed the cap, restoring the last accepted value
        const maxValue = this.maxValue();
        if (maxValue !== null && cleanValue !== '' && Number(cleanValue) > maxValue) {
          target.value = (this.value === null || this.value === undefined) ? '' : String(this.value);
          return;
        }

        if (val !== cleanValue) {
          // If non-digit characters were present, remove them
          target.value = cleanValue;
        }

        // Always update the component value and emit changes for digitOnly inputs
        this.value = cleanValue;
        this.valueChange.emit(cleanValue);
        this.onChange(cleanValue);

        // Emit debounced value
        this.emitDebouncedValue(cleanValue);
      });
    }
  }

  getInputClasses(): string {
    let classes = ['vms-input'];

    const inputClass = this.inputClass();
    if (inputClass) {
      classes.push(inputClass);
    }

    if (this.errorMessage()) {
      classes.push('vms-input-error');
    }

    return classes.join(' ');
  }

  getLabelClasses(): string {
    let classes = ['vms-input-label'];

    const labelClass = this.labelClass();
    if (labelClass) {
      classes.push(labelClass);
    }

    return classes.join(' ');
  }

  getRightTextClasses(): string {
    let classes = ['vms-right-text'];

    const rightTextClass = this.rightTextClass();
    if (rightTextClass) {
      classes.push(rightTextClass);
    }

    return classes.join(' ');
  }

  getInputWrapperClasses(): string {
    let classes = ['vms-input-wrapper'];

    if (this.rightText()) {
      classes.push('has-right-text');
    }

    if (this.isLoading()) {
      classes.push('has-loading');
    }

    return classes.join(' ');
  }

  getInputStylesWithPadding(): { [key: string]: string } {
    const styles = { ...this.inputStyles() };

    const isLoading = this.isLoading();
    if (this.rightText() || isLoading) {
      // Calculate padding based on content
      let paddingRight = '80px'; // Default padding

      if (isLoading) {
        paddingRight = '50px'; // Padding for loading spinner
      } else if (this.rightText()) {
        // Calculate padding based on right text length
        const textLength = this.rightText().length;

        if (textLength > 6) {
          paddingRight = '120px'; // Longer text needs more space
        } else if (textLength > 3) {
          paddingRight = '100px'; // Medium text
        } else if (textLength <= 2) {
          paddingRight = '60px'; // Short text like % or $
        }
      }

      styles['padding-right'] = paddingRight;
    }

    return styles;
  }

  getContainerStyles(): { [key: string]: string } {
    return {
      width: this.width()
    };
  }

  onInputChange(event: Event): void {
    // If digitOnly is enabled, let the ngAfterViewInit listener handle it
    if (this.digitOnly()) {
      return;
    }

    const target = event.target as HTMLInputElement;
    let newValue = this.type() === 'number' ? Number(target.value) : target.value;

    // Validate max value for number inputs
    const max = this.max();
    if (this.type() === 'number' && max !== null && typeof newValue === 'number') {
      if (newValue > max) {
        newValue = 0;
        target.value = '0';
      }
    }

    // Perform XSS and input validation if enabled
    if (this.enableValidation() && this.type() === 'text') {
      const validation = this.validateInput(String(newValue));
      
      if (!validation.isValid) {
        // Validation failed - emit error event and restore last valid value
        this.validationErrorEvent.emit(validation.error);
        target.value = String(this.lastValidValue);
        this.value = this.lastValidValue;
        
        // Don't emit the invalid value
        return;
      } else {
        // Validation passed - update last valid value
        this.lastValidValue = newValue;
      }
    }

    this.value = newValue;
    this.valueChange.emit(newValue);
    this.onChange(newValue);

    // Emit debounced value
    this.emitDebouncedValue(newValue);
  }

  onBlur(event: Event): void {
    // Validate max value on blur for number inputs
    const max = this.max();
    if (this.type() === 'number' && max !== null) {
      const target = event.target as HTMLInputElement;
      const numValue = Number(target.value);

      if (!isNaN(numValue) && numValue > max) {
        target.value = '0';
        this.value = 0;
        this.valueChange.emit(0);
        this.onChange(0);
      }
    }

    this.onTouched();
    this.inputBlur.emit(event);
  }

  onFocus(event: Event): void {
    this.inputFocus.emit(event);
  }

  onKeydown(event: KeyboardEvent): void {
    this.inputKeydown.emit(event);
  }

  /**
   * Prevents the mouse wheel from changing the value of a focused number input (VP-3526).
   * Blurring the field lets the page keep scrolling normally while the value stays untouched.
   */
  onWheel(event: WheelEvent): void {
    if (this.type() !== 'number') {
      return;
    }

    const target = event.target as HTMLInputElement;
    if (document.activeElement === target) {
      target.blur();
    }
  }

  onPaste(event: ClipboardEvent): void {
    // Validate pasted content if validation is enabled
    if (this.enableValidation() && this.type() === 'text') {
      const pastedData = event.clipboardData?.getData('text') || '';
      const validation = this.validateInput(pastedData);
      
      if (!validation.isValid) {
        // Prevent paste if validation fails and emit error event
        event.preventDefault();
        this.validationErrorEvent.emit(validation.error);
        return;
      }
    }
    
    this.inputPaste.emit(event);
  }

  // ControlValueAccessor implementation
  writeValue(value: any): void {
    // Properly handle 0 value - don't convert it to empty string
    this.value = (value !== null && value !== undefined) ? value : ''; // NOSONAR
    this.cdr.markForCheck();
  }

  registerOnChange(fn: any): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: any): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.disabled = isDisabled;
    this.cdr.markForCheck();
  }
}
