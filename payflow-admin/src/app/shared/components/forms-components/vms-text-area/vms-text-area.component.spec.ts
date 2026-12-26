import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { VmsTextAreaComponent } from './vms-text-area.component';

describe('VmsTextAreaComponent', () => {
  let component: VmsTextAreaComponent;
  let fixture: ComponentFixture<VmsTextAreaComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      declarations: [VmsTextAreaComponent],
      imports: [FormsModule]
    })
    .compileComponents();

    fixture = TestBed.createComponent(VmsTextAreaComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should generate unique ID', () => {
    expect(component.uniqueId).toContain('vms-textarea-');
    expect(component.uniqueId.length).toBeGreaterThan(12);
  });

  it('should implement ControlValueAccessor correctly', () => {
    const testValue = 'test value';
    
    // Test writeValue
    component.writeValue(testValue);
    expect(component.inputValue).toBe(testValue);
    
    // Test registerOnChange
    let changedValue = '';
    component.registerOnChange((value: string) => {
      changedValue = value;
    });
    
    component.inputValue = 'new value';
    expect(changedValue).toBe('new value');
  });

  it('should handle error state correctly', () => {
    expect(component.hasError).toBeFalsy();
    
    fixture.componentRef.setInput('errorMessage', 'Test error');
    expect(component.hasError).toBeTruthy();
  });

  it('should apply correct CSS classes', () => {
    expect(component.textareaClasses).toContain('vms-textarea');
    
    component.disabled = true;
    expect(component.textareaClasses).toContain('vms-textarea-disabled');
    
    fixture.componentRef.setInput('readonly', true);
    expect(component.textareaClasses).toContain('vms-textarea-readonly');

    fixture.componentRef.setInput('errorMessage', 'Error');
    expect(component.textareaClasses).toContain('vms-textarea-error');
  });
});
