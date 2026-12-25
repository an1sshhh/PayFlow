import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  OnInit,
  afterRenderEffect,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive } from '@angular/router';
import { filter } from 'rxjs/operators';

import { PfIconComponent } from '../../shared/components/ui-components/pf-icon/pf-icon.component';
import { ComponentAccessChild, ComponentAccessParent } from '../../shared/models/access.model';
import { SimpleAccessService } from '../../shared/services/simple-access.service';
import { menuDisplayLabel } from './side-access.config';

interface Flyout {
  label: string;
  direction: 'up' | 'down';
  left: number;
  /** Distance from the top of the viewport (opening downward). */
  top: number | null;
  /** Distance from the bottom of the viewport (opening upward). */
  bottom: number | null;
}

const FLYOUT_MAX_HEIGHT = 400;
const FLYOUT_HEADER_HEIGHT = 44;
const FLYOUT_ITEM_HEIGHT = 40;

/** The highlighted link of the current page: a submenu link or a direct link. */
const ACTIVE_LINK = '.sidebar__link--active, .sidebar__parent--link.sidebar__parent--active';

/**
 * Two-level side menu built from SIDE_MENU and the signed-in user's permissions
 * (SimpleAccessService). Labels are permission keys; the text shown comes from
 * menuDisplayLabel (sentence case).
 *
 * - Expanded: accordion of parents (icon, label, chevron); children are links. A connector line
 *   runs from the parent down to the active child.
 * - A parent with a `route` (Dashboard) is a direct link in both states: no chevron, submenu or
 *   flyout.
 * - Collapsed (desktop icon rail): parent icons only; a click opens a flyout with the parent's
 *   children, upward or downward depending on the room below.
 * - Below 992px the layout shows it as an off-canvas panel; a link tap emits `navigated`.
 */
@Component({
  selector: 'app-sidebar',
  standalone: true,
  imports: [RouterLink, RouterLinkActive, PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './sidebar.component.html',
  styleUrls: ['./sidebar.component.scss'],
  host: {
    '(document:click)': 'onDocumentClick($event)',
    '(document:keydown.escape)': 'closeFlyout()',
  },
})
export class SidebarComponent implements OnInit {
  readonly collapsed = input<boolean>(false);
  /** Emits when a link is followed (the mobile panel closes). */
  readonly navigated = output<void>();
  readonly collapseToggled = output<void>();
  /** Emits once, when the first menu tree has been built. */
  readonly menuLoaded = output<void>();

  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly router = inject(Router);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly parents = computed<ComponentAccessParent[]>(
    () => this.simpleAccess.access()?.componentAccess ?? [],
  );
  private readonly flyout = signal<Flyout | null>(null);
  protected readonly flyoutParent = computed(() => {
    const flyout = this.flyout();
    if (!flyout || !this.collapsed()) {
      return null;
    }
    const parent = this.parents().find((item) => item.label === flyout.label);
    return parent ? { parent, flyout } : null;
  });
  private loadedEmitted = false;
  /** Active item last scrolled into view ('' while collapsed), so it is revealed once per change. */
  private revealedKey = '';
  private revealTimer: ReturnType<typeof setTimeout> | undefined;

  /** Menu text for a label; the labels themselves stay the permission keys. */
  protected readonly displayLabel = menuDisplayLabel;

  constructor() {
    effect(() => {
      const collapsed = this.collapsed();
      untracked(() => {
        this.flyout.set(null);
        if (collapsed) {
          this.simpleAccess.collapseAll();
        } else {
          this.simpleAccess.updateMenuVisibilityByRoute(this.router.url);
        }
      });
    });

    // A page opened directly (or reached from elsewhere) can sit below the fold of the menu's
    // scroll area; bring its active item into view once its submenu has finished opening.
    afterRenderEffect(() => {
      const active = this.simpleAccess.active();
      this.parents();
      if (this.collapsed() || !active) {
        this.revealedKey = '';
        return;
      }
      const key = `${active.parentLabel} > ${active.childLabel ?? ''}`;
      const link = this.host.nativeElement.querySelector<HTMLElement>(ACTIVE_LINK);
      if (key === this.revealedKey || !link) {
        return;
      }
      this.revealedKey = key;
      const submenu = link.closest<HTMLElement>('.sidebar__submenu');
      clearTimeout(this.revealTimer);
      this.revealTimer = setTimeout(
        () => this.revealActiveLink(),
        submenu ? transitionMs(submenu) : 0,
      );
    });
    this.destroyRef.onDestroy(() => clearTimeout(this.revealTimer));
  }

  ngOnInit(): void {
    this.simpleAccess
      .loadUserAccess()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((tree) => {
        if (tree && !this.loadedEmitted) {
          this.loadedEmitted = true;
          this.menuLoaded.emit();
        }
      });

    this.router.events
      .pipe(
        filter((event): event is NavigationEnd => event instanceof NavigationEnd),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((event) => {
        this.flyout.set(null);
        this.simpleAccess.updateMenuVisibilityByRoute(event.urlAfterRedirects);
      });
  }

  protected isActiveParent(parent: ComponentAccessParent): boolean {
    return this.simpleAccess.active()?.parentLabel === parent.label;
  }

  protected isActiveChild(parent: ComponentAccessParent, child: ComponentAccessChild): boolean {
    const active = this.simpleAccess.active();
    return active?.parentLabel === parent.label && active.childLabel === child.label;
  }

  protected isFlyoutOpen(parent: ComponentAccessParent): boolean {
    return this.flyout()?.label === parent.label;
  }

  protected submenuId(parent: ComponentAccessParent): string {
    return `sidebar-submenu-${parent.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  }

  protected onParentClick(parent: ComponentAccessParent, event: MouseEvent): void {
    if (!this.collapsed()) {
      this.simpleAccess.toggleParent(parent.label);
      return;
    }
    event.stopPropagation();
    if (this.isFlyoutOpen(parent)) {
      this.flyout.set(null);
      return;
    }
    this.flyout.set(this.positionFlyout(parent, event.currentTarget as HTMLElement | null));
  }

  protected onLinkClick(): void {
    this.flyout.set(null);
    this.navigated.emit();
  }

  protected toggleCollapse(): void {
    this.flyout.set(null);
    this.collapseToggled.emit();
  }

  closeFlyout(): void {
    if (this.flyout()) {
      this.flyout.set(null);
    }
  }

  onDocumentClick(event: MouseEvent): void {
    if (!this.flyout()) {
      return;
    }
    const target = event.target as Node | null;
    if (!target || !this.host.nativeElement.contains(target)) {
      this.flyout.set(null);
    }
  }

  /** Scroll only the menu's own scroll area, and only as far as needed. */
  private revealActiveLink(): void {
    const root = this.host.nativeElement;
    const scroller = root.querySelector<HTMLElement>('.sidebar__scroll');
    const link = root.querySelector<HTMLElement>(ACTIVE_LINK);
    if (!scroller || !link) {
      return;
    }
    const view = scroller.getBoundingClientRect();
    const item = link.getBoundingClientRect();
    const margin = 8;
    if (item.top < view.top) {
      scroller.scrollTop -= view.top - item.top + margin;
    } else if (item.bottom > view.bottom) {
      scroller.scrollTop += item.bottom - view.bottom + margin;
    }
  }

  private positionFlyout(parent: ComponentAccessParent, trigger: HTMLElement | null): Flyout {
    const rect = trigger?.getBoundingClientRect();
    // Open 8px clear of the rail's edge, not of the (narrower, centred) icon button.
    const railRight = this.host.nativeElement.getBoundingClientRect().right;
    const viewportHeight = window.innerHeight;
    const height = Math.min(
      FLYOUT_MAX_HEIGHT,
      FLYOUT_HEADER_HEIGHT + parent.children.length * FLYOUT_ITEM_HEIGHT + 8,
    );
    if (!rect) {
      return { label: parent.label, direction: 'down', left: 0, top: 0, bottom: null };
    }
    const spaceBelow = viewportHeight - rect.top;
    const openUp = spaceBelow < height && rect.bottom > spaceBelow;
    return {
      label: parent.label,
      direction: openUp ? 'up' : 'down',
      left: Math.max(rect.right, railRight) + 8,
      top: openUp ? null : rect.top,
      bottom: openUp ? viewportHeight - rect.bottom : null,
    };
  }
}

/** Longest transition (duration + delay) on an element, in ms; 0 with reduced motion. */
function transitionMs(element: HTMLElement): number {
  const style = getComputedStyle(element);
  const toMs = (value: string) =>
    value.split(',').map((part) => {
      const text = part.trim();
      const amount = parseFloat(text) || 0;
      return text.endsWith('ms') ? amount : amount * 1000;
    });
  const durations = toMs(style.transitionDuration);
  const delays = toMs(style.transitionDelay);
  return Math.max(0, ...durations.map((duration, i) => duration + (delays[i] ?? 0)));
}
