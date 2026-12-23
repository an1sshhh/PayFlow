import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { BreadcrumbItem, PfBreadcrumbComponent } from './pf-breadcrumb.component';

describe('PfBreadcrumbComponent', () => {
  it('links every crumb but the last, with optional query params', () => {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    const fixture = TestBed.createComponent(PfBreadcrumbComponent);
    fixture.componentRef.setInput('items', [
      { label: 'Merchants', link: '/merchant' },
      { label: 'Smart routing', link: '/merchant-route/edit/mer_1', queryParams: { tab: 'routing' } },
      { label: 'Edit rule' },
    ] satisfies BreadcrumbItem[]);
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;
    const links = Array.from(element.querySelectorAll<HTMLAnchorElement>('a'));
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/merchant',
      '/merchant-route/edit/mer_1?tab=routing',
    ]);
    const current = element.querySelector('[aria-current="page"]');
    expect(current?.textContent?.trim()).toBe('Edit rule');
    fixture.destroy();
  });
});
