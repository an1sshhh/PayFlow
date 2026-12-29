import { ComponentFixture, TestBed } from '@angular/core/testing';
import { expect, vi } from 'vitest';
import { PfTextAreaComponent } from './text-area.component';

describe('PfTextAreaComponent', () => {
  let fixture: ComponentFixture<PfTextAreaComponent>;
  let control: HTMLTextAreaElement;

  beforeEach(() => {
    fixture = TestBed.createComponent(PfTextAreaComponent);
    fixture.detectChanges();
    control = fixture.nativeElement.querySelector('textarea');
  });

  it('writes without emitting and emits each edit once', () => {
    const form = vi.fn();
    const page = vi.fn();
    fixture.componentInstance.registerOnChange(form);
    fixture.componentInstance.valueChange.subscribe(page);
    fixture.componentInstance.writeValue('note');
    fixture.detectChanges();
    expect(control.value).toBe('note');
    expect(form).not.toHaveBeenCalled();

    control.value = 'a longer note';
    control.dispatchEvent(new Event('input'));
    expect(form).toHaveBeenCalledExactlyOnceWith('a longer note');
    expect(page).toHaveBeenCalledExactlyOnceWith('a longer note');
  });

  it('marks itself touched and tells the page on blur', () => {
    const touched = vi.fn();
    const blurred = vi.fn();
    fixture.componentInstance.registerOnTouched(touched);
    fixture.componentInstance.blur.subscribe(blurred);
    control.dispatchEvent(new Event('blur'));
    expect(touched).toHaveBeenCalledTimes(1);
    expect(blurred).toHaveBeenCalledTimes(1);
  });

  it('does not cut text that is longer than maxlength', () => {
    fixture.componentRef.setInput('maxlength', 5);
    fixture.detectChanges();
    expect(control.hasAttribute('maxlength')).toBe(false);
  });

  it('can be disabled by the page or the form', () => {
    fixture.componentInstance.setDisabledState(true);
    fixture.detectChanges();
    expect(control.disabled).toBe(true);
    fixture.componentRef.setInput('disabled', false);
    fixture.detectChanges();
    expect(control.disabled).toBe(false);
  });
});
