import { TestBed } from '@angular/core/testing';
import { PfIconComponent } from './icon.component';
import { PF_ICONS, pfIconPaths } from './icon-paths';

describe('PfIconComponent', () => {
  it('accepts new names, old .svg names and paths, and Font Awesome names', () => {
    expect(pfIconPaths('close')).toBe(PF_ICONS.close);
    expect(pfIconPaths('close.svg')).toBe(PF_ICONS.close);
    expect(pfIconPaths('/assets/vms_images/sidebar/coins.svg')).toBe(PF_ICONS.coins);
    expect(pfIconPaths('./assets/media/svg/icons/General/User.svg')).toBe(PF_ICONS.user);
    expect(pfIconPaths('fa-rotate-left')).toBe(PF_ICONS.undo);
    expect(pfIconPaths('constructor')).toBeNull();
  });

  it('is decorative unless it has a label', () => {
    const fixture = TestBed.createComponent(PfIconComponent);
    fixture.componentRef.setInput('name', 'warning');
    fixture.componentRef.setInput('size', '16px');
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    const svg = host.querySelector('svg')!;
    expect(host.style.width).toBe('16px');
    expect(svg.querySelectorAll('path').length).toBe(PF_ICONS.warning.length);
    expect(svg.getAttribute('aria-hidden')).toBe('true');

    fixture.componentRef.setInput('label', 'Needs attention');
    fixture.detectChanges();
    expect(svg.getAttribute('aria-hidden')).toBeNull();
    expect(svg.getAttribute('role')).toBe('img');
    expect(svg.getAttribute('aria-label')).toBe('Needs attention');
  });
});
