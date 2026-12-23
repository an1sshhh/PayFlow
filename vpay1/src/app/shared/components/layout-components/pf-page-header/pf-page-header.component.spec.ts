import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { PfPageHeaderComponent } from './pf-page-header.component';

describe('PfPageHeaderComponent', () => {
  let fixture: ComponentFixture<PfPageHeaderComponent>;
  let element: HTMLElement;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    fixture = TestBed.createComponent(PfPageHeaderComponent);
    fixture.componentRef.setInput('title', 'Edit rule');
    element = fixture.nativeElement as HTMLElement;
  });

  afterEach(() => fixture.destroy());

  it('renders the title and a plain subtitle by default', () => {
    fixture.componentRef.setInput('subtitle', 'Every payment routed through PayFlow');
    fixture.detectChanges();
    expect(element.querySelector('h2')?.textContent?.trim()).toBe('Edit rule');
    const subtitle = element.querySelector('.page-subtitle')!;
    expect(subtitle.textContent?.trim()).toBe('Every payment routed through PayFlow');
    expect(subtitle.classList.contains('pf-page-header__subtitle--mono')).toBe(false);
    expect(element.querySelector('.pf-page-header__back')).toBeNull();
  });

  it('renders the subtitle in the mono ID style with subtitleMono', () => {
    fixture.componentRef.setInput('subtitle', 'pay_OuCF2kvVEl1P6U2a6hdnjf');
    fixture.componentRef.setInput('subtitleMono', true);
    fixture.detectChanges();
    expect(element.querySelector('.page-subtitle')?.classList).toContain(
      'pf-page-header__subtitle--mono',
    );
  });

  it('adds backQueryParams to the back link', () => {
    fixture.componentRef.setInput('backLink', '/merchant-route/edit/mer_1');
    fixture.componentRef.setInput('backQueryParams', { tab: 'routing' });
    fixture.componentRef.setInput('backLabel', 'Smart routing');
    fixture.detectChanges();
    const back = element.querySelector<HTMLAnchorElement>('.pf-page-header__back')!;
    expect(back.getAttribute('href')).toBe('/merchant-route/edit/mer_1?tab=routing');
    expect(back.getAttribute('aria-label')).toBe('Smart routing');
  });

  it('keeps a back link without query params unchanged', () => {
    fixture.componentRef.setInput('backLink', ['/transactions']);
    fixture.detectChanges();
    expect(element.querySelector('.pf-page-header__back')?.getAttribute('href')).toBe(
      '/transactions',
    );
  });
});
