import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { VmsInputComponent } from './vms-input.component';

describe('VmsInputComponent - XSS Validation Tests', () => {
  let component: VmsInputComponent;
  let fixture: ComponentFixture<VmsInputComponent>;
  let inputElement: HTMLInputElement;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [VmsInputComponent, FormsModule]
    }).compileComponents();

    fixture = TestBed.createComponent(VmsInputComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    inputElement = fixture.nativeElement.querySelector('input');
  });

  describe('XSS Pattern Detection', () => {
    beforeEach(() => {
      fixture.componentRef.setInput('enableValidation', true);
      fixture.componentRef.setInput('type', 'text');
    });

    it('should block script tag injection', () => {
      const maliciousInput = '<script>alert("XSS")</script>';
      const event = new Event('input');
      
      inputElement.value = maliciousInput;
      Object.defineProperty(event, 'target', { value: inputElement, enumerable: true });
      
      component.onInputChange(event);
      
      expect(component.validationError).toBeTruthy();
      expect(component.validationError).toContain('malicious');
      expect(component.value).not.toBe(maliciousInput);
    });

    it('should block onerror event handler', () => {
      const maliciousInput = '<img src=x onerror=alert(1)>';
      const event = new Event('input');
      
      inputElement.value = maliciousInput;
      Object.defineProperty(event, 'target', { value: inputElement, enumerable: true });
      
      component.onInputChange(event);
      
      expect(component.validationError).toBeTruthy();
    });

    it('should block javascript protocol', () => {
      const maliciousInput = 'javascript:alert(1)';
      const event = new Event('input');
      
      inputElement.value = maliciousInput;
      Object.defineProperty(event, 'target', { value: inputElement, enumerable: true });
      
      component.onInputChange(event);
      
      expect(component.validationError).toBeTruthy();
    });

    it('should block iframe injection', () => {
      const maliciousInput = '<iframe src="evil.com"></iframe>';
      const event = new Event('input');
      
      inputElement.value = maliciousInput;
      Object.defineProperty(event, 'target', { value: inputElement, enumerable: true });
      
      component.onInputChange(event);
      
      expect(component.validationError).toBeTruthy();
    });

    it('should block svg with script', () => {
      const maliciousInput = '<svg onload=alert(1)>';
      const event = new Event('input');
      
      inputElement.value = maliciousInput;
      Object.defineProperty(event, 'target', { value: inputElement, enumerable: true });
      
      component.onInputChange(event);
      
      expect(component.validationError).toBeTruthy();
    });

    it('should block style expression', () => {
      const maliciousInput = '<div style="expression(alert(1))">Test</div>';
      const event = new Event('input');
      
      inputElement.value = maliciousInput;
      Object.defineProperty(event, 'target', { value: inputElement, enumerable: true });
      
      component.onInputChange(event);
      
      expect(component.validationError).toBeTruthy();
    });

    it('should block onclick event', () => {
      const maliciousInput = '<div onclick="malicious()">Click me</div>';
      const event = new Event('input');
      
      inputElement.value = maliciousInput;
      Object.defineProperty(event, 'target', { value: inputElement, enumerable: true });
      
      component.onInputChange(event);
      
      expect(component.validationError).toBeTruthy();
    });

    it('should block eval function', () => {
      const maliciousInput = 'eval(maliciousCode)';
      const event = new Event('input');
      
      inputElement.value = maliciousInput;
      Object.defineProperty(event, 'target', { value: inputElement, enumerable: true });
      
      component.onInputChange(event);
      
      expect(component.validationError).toBeTruthy();
    });
  });

  describe('Normal Input Acceptance', () => {
    beforeEach(() => {
      fixture.componentRef.setInput('enableValidation', true);
      fixture.componentRef.setInput('type', 'text');
    });

    it('should allow normal text', () => {
      const normalInput = 'John Doe';
      const event = new Event('input');
      
      inputElement.value = normalInput;
      Object.defineProperty(event, 'target', { value: inputElement, enumerable: true });
      
      component.onInputChange(event);
      
      expect(component.validationError).toBe('');
      expect(component.value).toBe(normalInput);
    });

    it('should allow URLs without javascript protocol', () => {
      const normalInput = 'https://example.com';
      const event = new Event('input');
      
      inputElement.value = normalInput;
      Object.defineProperty(event, 'target', { value: inputElement, enumerable: true });
      
      component.onInputChange(event);
      
      expect(component.validationError).toBe('');
      expect(component.value).toBe(normalInput);
    });

    it('should allow email addresses', () => {
      const normalInput = 'user@example.com';
      const event = new Event('input');
      
      inputElement.value = normalInput;
      Object.defineProperty(event, 'target', { value: inputElement, enumerable: true });
      
      component.onInputChange(event);
      
      expect(component.validationError).toBe('');
      expect(component.value).toBe(normalInput);
    });

    it('should allow numbers and special characters', () => {
      const normalInput = '123-456-7890 ext. 123';
      const event = new Event('input');
      
      inputElement.value = normalInput;
      Object.defineProperty(event, 'target', { value: inputElement, enumerable: true });
      
      component.onInputChange(event);
      
      expect(component.validationError).toBe('');
      expect(component.value).toBe(normalInput);
    });
  });

  describe('Custom Validation Patterns', () => {
    beforeEach(() => {
      fixture.componentRef.setInput('enableValidation', true);
      fixture.componentRef.setInput('type', 'text');
    });

    it('should block custom patterns', () => {
      fixture.componentRef.setInput('customValidationPatterns', ['\\btest\\b', '\\d{16}']);
      
      const forbiddenInput = 'This is a test';
      const event = new Event('input');
      
      inputElement.value = forbiddenInput;
      Object.defineProperty(event, 'target', { value: inputElement, enumerable: true });
      
      component.onInputChange(event);
      
      expect(component.validationError).toBeTruthy();
    });

    it('should block credit card patterns', () => {
      fixture.componentRef.setInput('customValidationPatterns', ['\\d{16}']);
      
      const creditCard = '1234567812345678';
      const event = new Event('input');
      
      inputElement.value = creditCard;
      Object.defineProperty(event, 'target', { value: inputElement, enumerable: true });
      
      component.onInputChange(event);
      
      expect(component.validationError).toBeTruthy();
    });
  });

  describe('Paste Event Validation', () => {
    beforeEach(() => {
      fixture.componentRef.setInput('enableValidation', true);
      fixture.componentRef.setInput('type', 'text');
    });

    it('should block malicious pasted content', () => {
      const maliciousContent = '<script>alert("XSS")</script>';
      const clipboardData = {
        getData: (format: string) => maliciousContent
      } as DataTransfer;
      
      const pasteEvent = new ClipboardEvent('paste', { clipboardData });
      spyOn(pasteEvent, 'preventDefault');
      
      component.onPaste(pasteEvent);
      
      expect(pasteEvent.preventDefault).toHaveBeenCalled();
      expect(component.validationError).toBeTruthy();
    });

    it('should allow normal pasted content', () => {
      const normalContent = 'Normal text content';
      const clipboardData = {
        getData: (format: string) => normalContent
      } as DataTransfer;
      
      const pasteEvent = new ClipboardEvent('paste', { clipboardData });
      spyOn(pasteEvent, 'preventDefault');
      
      component.onPaste(pasteEvent);
      
      expect(pasteEvent.preventDefault).not.toHaveBeenCalled();
      expect(component.validationError).toBe('');
    });
  });

  describe('Backward Compatibility', () => {
    it('should not validate when enableValidation is false', () => {
      fixture.componentRef.setInput('enableValidation', false);
      fixture.componentRef.setInput('type', 'text');
      
      const maliciousInput = '<script>alert("XSS")</script>';
      const event = new Event('input');
      
      inputElement.value = maliciousInput;
      Object.defineProperty(event, 'target', { value: inputElement, enumerable: true });
      
      component.onInputChange(event);
      
      expect(component.validationError).toBe('');
      // Note: In real scenario without validation, malicious input would be accepted
    });

    it('should not affect number inputs', () => {
      fixture.componentRef.setInput('enableValidation', true);
      fixture.componentRef.setInput('type', 'number');
      
      const numberInput = '12345';
      const event = new Event('input');
      
      inputElement.value = numberInput;
      Object.defineProperty(event, 'target', { value: inputElement, enumerable: true });
      
      component.onInputChange(event);
      
      expect(component.value).toBe(12345);
    });
  });

  describe('Custom Error Messages', () => {
    it('should display custom validation error message', () => {
      fixture.componentRef.setInput('enableValidation', true);
      fixture.componentRef.setInput('type', 'text');
      fixture.componentRef.setInput('validationErrorMessage', 'Custom error: Invalid input detected');
      
      const maliciousInput = '<script>alert(1)</script>';
      const event = new Event('input');
      
      inputElement.value = maliciousInput;
      Object.defineProperty(event, 'target', { value: inputElement, enumerable: true });
      
      component.onInputChange(event);
      
      expect(component.validationError).toBe('Custom error: Invalid input detected');
    });
  });

  describe('Edge Cases', () => {
    beforeEach(() => {
      fixture.componentRef.setInput('enableValidation', true);
      fixture.componentRef.setInput('type', 'text');
    });

    it('should handle empty input', () => {
      const emptyInput = '';
      const event = new Event('input');
      
      inputElement.value = emptyInput;
      Object.defineProperty(event, 'target', { value: inputElement, enumerable: true });
      
      component.onInputChange(event);
      
      expect(component.validationError).toBe('');
      expect(component.value).toBe(emptyInput);
    });

    it('should handle case-insensitive XSS patterns', () => {
      const maliciousInput = '<SCRIPT>alert(1)</SCRIPT>';
      const event = new Event('input');
      
      inputElement.value = maliciousInput;
      Object.defineProperty(event, 'target', { value: inputElement, enumerable: true });
      
      component.onInputChange(event);
      
      expect(component.validationError).toBeTruthy();
    });

    it('should restore last valid value on invalid input', () => {
      // Set initial valid value
      component.value = 'Valid text';
      component['lastValidValue'] = 'Valid text';
      
      // Try to input malicious content
      const maliciousInput = '<script>alert(1)</script>';
      const event = new Event('input');
      
      inputElement.value = maliciousInput;
      Object.defineProperty(event, 'target', { value: inputElement, enumerable: true });
      
      component.onInputChange(event);
      
      expect(component.value).toBe('Valid text');
      expect(inputElement.value).toBe('Valid text');
    });
  });

  describe('Real-world XSS Test Cases', () => {
    beforeEach(() => {
      fixture.componentRef.setInput('enableValidation', true);
      fixture.componentRef.setInput('type', 'text');
    });

    const xssPayloads = [
      '<script>alert("XSS")</script>',
      '<img src=x onerror=alert(1)>',
      '<svg onload=alert(1)>',
      'javascript:alert(1)',
      '<iframe src="javascript:alert(1)"></iframe>',
      '<body onload=alert(1)>',
      '<input onfocus="alert(1)">',
      '<select onfocus="alert(1)">',
      '<textarea onfocus="alert(1)">',
      '<object data="javascript:alert(1)">',
      '<embed src="javascript:alert(1)">',
      '<a href="javascript:alert(1)">Click</a>',
      '<form action="javascript:alert(1)">',
      '<button onclick="alert(1)">Click</button>',
      '<div style="expression(alert(1))">',
      '<!--<script>alert(1)</script>-->',
      '<![CDATA[<script>alert(1)</script>]]>',
      'onerror="alert(1)"',
      'onclick="alert(1)"',
      'onload="alert(1)"'
    ];

    xssPayloads.forEach((payload, index) => {
      it(`should block XSS payload #${index + 1}: ${payload.substring(0, 30)}...`, () => {
        const event = new Event('input');
        
        inputElement.value = payload;
        Object.defineProperty(event, 'target', { value: inputElement, enumerable: true });
        
        component.onInputChange(event);
        
        expect(component.validationError).toBeTruthy();
      });
    });
  });
});
