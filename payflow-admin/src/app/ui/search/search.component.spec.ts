import { TestBed } from '@angular/core/testing';
import { expect, vi } from 'vitest';
import { PfSearchComponent } from './search.component';

describe('PfSearchComponent', () => {
  it('emits {text, field} and keeps the field it was given', () => {
    const fixture = TestBed.createComponent(PfSearchComponent);
    const form = vi.fn();
    fixture.componentInstance.registerOnChange(form);
    const written = { text: 'fal', field: 'name' };
    fixture.componentInstance.writeValue(written);
    fixture.detectChanges();
    const input: HTMLInputElement = fixture.nativeElement.querySelector('input');
    expect(input.value).toBe('fal');
    input.value = 'falcon';
    input.dispatchEvent(new Event('input'));
    expect(form).toHaveBeenCalledExactlyOnceWith({ text: 'falcon', field: 'name' });
    expect(written.text).toBe('fal');
  });
});
