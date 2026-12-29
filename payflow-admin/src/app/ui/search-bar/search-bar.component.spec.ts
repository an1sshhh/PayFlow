import { ComponentFixture, TestBed } from '@angular/core/testing';
import { expect, vi } from 'vitest';
import { PfSearchBarComponent } from './search-bar.component';

describe('PfSearchBarComponent', () => {
  let fixture: ComponentFixture<PfSearchBarComponent>;
  let bar: PfSearchBarComponent;
  let input: HTMLInputElement;
  let searches: string[];
  const type = (text: string) => {
    input.value = text;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };
  const press = (key: string, target: EventTarget = input) => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    fixture.detectChanges();
  };
  const start = (inputs: Record<string, unknown> = {}) => {
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    input = fixture.nativeElement.querySelector('input');
  };

  beforeEach(() => {
    vi.useFakeTimers();
    fixture = TestBed.createComponent(PfSearchBarComponent);
    document.body.appendChild(fixture.nativeElement);
    bar = fixture.componentInstance;
    searches = [];
    bar.search.subscribe(text => searches.push(text));
  });

  afterEach(() => {
    fixture.destroy();
    vi.useRealTimers();
  });

  it('searches once after a pause in typing', () => {
    const values: string[] = [];
    start();
    bar.valueChange.subscribe(value => values.push(value));
    type('fa');
    vi.advanceTimersByTime(200);
    type('fal');
    vi.advanceTimersByTime(299);
    expect(searches).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(searches).toEqual(['fal']);
    expect(values).toEqual(['fa', 'fal']);
  });

  it('searches at once on Enter and on the magnifier', () => {
    start({ value: 'x' });
    press('Enter');
    fixture.nativeElement.querySelector('.go').click();
    expect(searches).toEqual(['x', 'x']);
  });

  it('holds back text shorter than minLength, but not an empty box', () => {
    start({ minLength: 3 });
    type('fa');
    vi.advanceTimersByTime(300);
    expect(searches).toEqual([]);
    type('');
    vi.advanceTimersByTime(300);
    expect(searches).toEqual(['']);
  });

  it('resets the list on clear, and stays quiet on clearSilently', () => {
    start({ value: 'abc', searchOnType: false });
    const cleared = vi.fn();
    bar.clear.subscribe(cleared);
    type('abcd');
    vi.advanceTimersByTime(1000);
    expect(searches).toEqual([]);
    bar.clearSearch();
    expect([searches, cleared.mock.calls.length, bar.value]).toEqual([[''], 1, '']);
    bar.value = 'again';
    bar.clearSilently();
    vi.advanceTimersByTime(1000);
    expect([searches, cleared.mock.calls.length, bar.value]).toEqual([[''], 1, '']);
  });

  it('clears on Escape only while focused, and only once', () => {
    start({ value: 'abc' });
    const cleared = vi.fn();
    bar.clear.subscribe(cleared);
    press('Escape', document);
    expect(bar.value).toBe('abc');
    input.focus();
    press('Escape');
    expect(bar.value).toBe('');
    expect(cleared).toHaveBeenCalledTimes(1);
  });

  it('does not search after it is gone', () => {
    start();
    type('late');
    fixture.destroy();
    vi.advanceTimersByTime(1000);
    expect(searches).toEqual([]);
  });

  it('picks a suggestion with the arrow keys, and never renders its text as HTML', () => {
    const picked = vi.fn();
    start({ suggestions: [{ id: '1', text: 'Falcon' }, { id: '2', text: '<img src=x> falafel' }] });
    bar.suggestionSelect.subscribe(picked);
    type('fal');
    const items = () => [...fixture.nativeElement.querySelectorAll('li')] as HTMLElement[];
    expect(items()[1].querySelector('img')).toBeNull();
    expect(items()[1].querySelector('b')!.textContent).toBe('fal');
    press('ArrowUp');
    press('ArrowDown');
    press('Enter');
    expect(picked).toHaveBeenCalledExactlyOnceWith({ id: '1', text: 'Falcon' });
    expect(bar.value).toBe('Falcon');
    expect(items()).toEqual([]);
  });
});
