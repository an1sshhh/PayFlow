import { DestroyRef, Directive, ElementRef, afterNextRender, inject, signal } from '@angular/core';

/** Marks a sideways scroller with `edge-start` and `edge-end` while columns are hidden on that side. */
@Directive({
  selector: '[appScrollEdges]',
  standalone: true,
  host: { '[class.edge-start]': 'before()', '[class.edge-end]': 'after()', '(scroll)': 'measure()' },
})
export class ScrollEdgesDirective {
  protected readonly before = signal(false);
  protected readonly after = signal(false);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const observer = new ResizeObserver(() => this.measure());
      observer.observe(this.host);
      if (this.host.firstElementChild) observer.observe(this.host.firstElementChild);
      destroyRef.onDestroy(() => observer.disconnect());
      this.measure();
    });
  }

  protected measure(): void {
    const { scrollLeft, clientWidth, scrollWidth } = this.host;
    this.before.set(scrollLeft > 1);
    this.after.set(scrollLeft + clientWidth < scrollWidth - 1);
  }
}
