import { BreakpointObserver } from '@angular/cdk/layout';
import { Signal, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { map } from 'rxjs/operators';

export type Viewport = 'phone' | 'tablet' | 'desktop';

// The same limits as src/styles/_tokens.scss.
const TABLET = '(min-width: 768px)';
const DESKTOP = '(min-width: 1200px)';

/** The size class of the window. Call it in an injection context. */
export function viewport(): Signal<Viewport> {
  return toSignal(
    inject(BreakpointObserver)
      .observe([TABLET, DESKTOP])
      .pipe(
        map(({ breakpoints }): Viewport => (breakpoints[DESKTOP] ? 'desktop' : breakpoints[TABLET] ? 'tablet' : 'phone')),
      ),
    { initialValue: 'desktop' },
  );
}
