import { TestBed } from '@angular/core/testing';

import { PasswordStrengthComponent } from './password-strength.component';

describe('PasswordStrengthComponent', () => {
  function render(password: string): HTMLElement {
    const fixture = TestBed.createComponent(PasswordStrengthComponent);
    fixture.componentRef.setInput('password', password);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('lights as many bars as the level and prints the label', () => {
    const element = render('abcdEF12');
    expect(element.querySelectorAll('.strength__bar--on').length).toBe(3);
    expect(element.textContent).toContain('Average');
  });

  it('shows no label and no lit bar for an empty password', () => {
    const element = render('');
    expect(element.querySelectorAll('.strength__bar--on').length).toBe(0);
    expect(element.querySelector('.strength__label')?.textContent?.trim()).toBe('');
  });
});
