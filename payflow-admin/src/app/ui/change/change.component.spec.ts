import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { PfChangeComponent } from './change.component';

describe('PfChangeComponent', () => {
  const show = (value: unknown, good = 'up'): [string, string | undefined] => {
    const fixture = TestBed.createComponent(PfChangeComponent);
    fixture.componentRef.setInput('value', value);
    fixture.componentRef.setInput('good', good);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    return [host.textContent!.trim(), host.dataset['tone']];
  };

  it('writes the sign and colours by what is favourable', () => {
    expect(show(2.456)).toEqual(['+2.46%', 'good']);
    expect(show(-0.3)).toEqual(['−0.3%', 'bad']);
    expect(show(-0.3, 'down')).toEqual(['−0.3%', 'good']);
    expect(show(5, 'none')).toEqual(['+5%', 'neutral']);
    expect(show(0)).toEqual(['0%', 'neutral']);
  });

  it('takes text as given and shows nothing for nothing', () => {
    expect(show('-12 payments')).toEqual(['-12 payments', 'bad']);
    expect(show('0.0%')).toEqual(['0.0%', 'neutral']);
    expect([null, undefined, '', NaN, Infinity].map(v => show(v)[0])).toEqual(['', '', '', '', '']);
  });
});
