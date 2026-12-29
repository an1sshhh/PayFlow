import { A11yModule } from '@angular/cdk/a11y';
import { CdkMenu, CdkMenuItem, CdkMenuTrigger } from '@angular/cdk/menu';
import { ConnectedPosition } from '@angular/cdk/overlay';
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
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink } from '@angular/router';
import { SimpleAccessService } from '../../shared/services/simpleaccess.service';
import { PfIconComponent } from '../../ui/icon/icon.component';
import { BrandLogoComponent } from '../brand-logo/brand-logo.component';
import { MenuItem, activeMenuRoute, menuIcon, menuSections, sentenceCase } from '../nav';
import { viewport } from '../viewport';

interface AccessEntry {
  label?: string;
  name?: string;
  icon?: string;
  route?: string;
  children?: AccessEntry[];
}

/**
 * Main navigation. Desktop: a column that folds to icons. Tablet: icons, and the full menu opens over
 * the page. Phone: a drawer that the layout opens through `drawerOpen`. What the layout projects stands
 * at the foot.
 */
@Component({
  selector: 'app-sidebar',
  standalone: true,
  imports: [A11yModule, BrandLogoComponent, CdkMenu, CdkMenuItem, CdkMenuTrigger, PfIconComponent, RouterLink],
  templateUrl: './sidebar.component.html',
  styleUrl: './sidebar.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.is-compact]': 'compact()',
    '[class.is-open]': 'overlay()',
    '(document:keydown.escape)': 'onEscape($event)',
  },
})
export class SidebarComponent implements OnInit {
  readonly drawerOpen = input(false);
  /** False once the menu is there; the layout keeps its loading screen until then. */
  readonly sidebarToggle = output<boolean>();
  /** The phone drawer asks to be closed. */
  readonly drawerClose = output<void>();
  readonly searchOpen = output<void>();

  readonly view = viewport();
  readonly isCollapsed = signal(false);

  /** Icons only. */
  readonly compact = computed(() => this.view() !== 'phone' && this.isCollapsed());
  /** The menu lies over the page, which cannot be used meanwhile. */
  readonly overlay = computed(() =>
    this.view() === 'phone' ? this.drawerOpen() : this.view() === 'tablet' && !this.isCollapsed(),
  );

  /** What the user may open, also the source of the page search. */
  readonly menu = signal<MenuItem[]>([]);
  protected readonly sections = computed(() => menuSections(this.menu()));
  protected readonly activeRoute = signal<string | null>(null);
  protected readonly openGroups = signal<ReadonlySet<MenuItem>>(new Set());

  protected readonly shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
  protected readonly icon = menuIcon;
  protected readonly text = sentenceCase;
  /** Where the sub-menu opens when only icons are shown: beside the icon, level with its top or bottom. */
  protected readonly beside: ConnectedPosition[] = [
    { originX: 'end', originY: 'top', overlayX: 'start', overlayY: 'top', offsetX: 12, offsetY: -8 },
    { originX: 'end', originY: 'bottom', overlayX: 'start', overlayY: 'bottom', offsetX: 12, offsetY: 8 },
  ];

  private readonly access = inject(SimpleAccessService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly closeButton = viewChild<ElementRef<HTMLElement>>('closeButton');

  constructor() {
    effect(() => {
      const view = this.view();
      untracked(() => this.isCollapsed.set(view === 'tablet'));
    });
    afterRenderEffect(() => {
      if (this.overlay() && this.view() === 'phone') this.closeButton()?.nativeElement.focus({ preventScroll: true });
    });
  }

  ngOnInit(): void {
    this.access
      .loadUserAccess()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(access => {
        this.menu.set(this.readMenu(access?.componentAccess ?? []));
        this.followRoute(this.router.url);
        if (!this.openGroups().size && !this.activeRoute()) this.openGroups.set(new Set(this.menu().slice(0, 1)));
        this.sidebarToggle.emit(!this.menu().length);
      });

    this.router.events.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(event => {
      if (event instanceof NavigationEnd) this.followRoute(event.urlAfterRedirects);
    });
  }

  toggle(item: MenuItem): void {
    this.openGroups.update(open => {
      const next = new Set(open);
      if (!next.delete(item)) next.add(item);
      return next;
    });
  }

  toggleSidebar(): void {
    this.isCollapsed.update(collapsed => !collapsed);
    if (!this.isCollapsed()) this.openActiveGroup();
  }

  /** Closes a menu that lies over the page; a docked one stays. */
  dismiss(): void {
    if (!this.overlay()) return;
    if (this.view() === 'phone') this.drawerClose.emit();
    else this.isCollapsed.set(true);
  }

  protected onEscape(event: Event): void {
    if (!event.defaultPrevented) this.dismiss();
  }

  protected isActive(item: MenuItem): boolean {
    const route = this.activeRoute();
    return !!route && (item.route === route || !!item.children?.some(child => child.route === route));
  }

  private followRoute(url: string): void {
    this.activeRoute.set(activeMenuRoute(url, this.menu()));
    this.openActiveGroup();
  }

  private openActiveGroup(): void {
    if (this.activeRoute()) this.openGroups.set(new Set(this.menu().filter(item => item.children && this.isActive(item))));
  }

  private readMenu(access: AccessEntry[]): MenuItem[] {
    return access.map(entry => {
      const label = entry.label || entry.name || '';
      const children = entry.children?.map(child => ({ label: child.label || child.name || '', route: child.route }));
      // A lone child named after its parent becomes a direct link instead of a sub-menu.
      const direct = children?.length === 1 && children[0].label === label ? children[0].route : undefined;
      return { label, icon: entry.icon, route: direct, children: direct ? undefined : children };
    });
  }
}
