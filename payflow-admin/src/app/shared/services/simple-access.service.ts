import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { BehaviorSubject, Observable } from 'rxjs';
import { map } from 'rxjs/operators';

import { SIDE_MENU } from '../../layouts/sidebar/side-access.config';
import {
  AccessName,
  ActiveMenuItem,
  ComponentAccessChild,
  ComponentAccessParent,
  SideMenuChild,
  SimpleUserAccess,
} from '../models/access.model';
import { RoutePermission } from '../models/auth.model';
import { AuthService } from './auth.service';
import { UserService } from './user.service';

/**
 * The signed-in user's menu and page access.
 *
 * The menu is the static SIDE_MENU (layouts/sidebar/side-access.config.ts) filtered by the
 * permissions of `GET /core/auth/me`: a child is kept when the role may view its API entry, and
 * its access is 'View' (+ 'Export') plus 'Edit' / 'Delete' when the role may write. A direct link
 * (Dashboard) is kept when the role may view its API entry.
 *
 * Pages ask with the menu labels (MENU_PERMISSIONS in app.permissions.ts):
 *   protected readonly canEdit = computed(() => this.simpleAccess.can(MENU_PERMISSIONS.transactions, 'Edit'));
 *   this.simpleAccess.getData('Payments', 'Transactions').subscribe((child) => ...);
 */
@Injectable({ providedIn: 'root' })
export class SimpleAccessService {
  private readonly auth = inject(AuthService);
  private readonly userService = inject(UserService);
  private readonly router = inject(Router);

  /**
   * Access tree without any UI state, derived from the permissions signal. Always current, so
   * guards and `can()` never wait for the sidebar.
   */
  private readonly baseTree = computed<ComponentAccessParent[] | null>(() => {
    const user = this.userService.user();
    this.userService.permissions();
    return user ? untracked(() => this.buildTree()) : null;
  });

  /** Tree rendered by the sidebar (with expanded / connector state). */
  private readonly state = signal<SimpleUserAccess | null>(null);
  private readonly activeEntry = signal<ActiveMenuItem | null>(null);
  private readonly subject = new BehaviorSubject<SimpleUserAccess | null>(null);

  /** The menu tree (reference panel API): emits null while signed out. */
  readonly userAccess$: Observable<SimpleUserAccess | null> = this.subject.asObservable();
  /** The menu tree as a signal (the sidebar renders it). */
  readonly access = this.state.asReadonly();
  /** Menu item of the current URL (last `updateMenuVisibilityByRoute` / build), or null. */
  readonly active = this.activeEntry.asReadonly();

  constructor() {
    effect(() => {
      const base = this.baseTree();
      untracked(() => {
        if (base === null) {
          this.publish(null);
        } else {
          this.rebuild(this.router.url);
        }
      });
    });
  }

  /**
   * Makes sure the session is loaded (`GET /core/auth/me` after a reload), then builds the menu
   * tree for the current URL. Emits null when there is no usable session.
   */
  loadUserAccess(): Observable<SimpleUserAccess | null> {
    return this.auth.ensureSession().pipe(
      map((ready) => {
        if (!ready || this.baseTree() === null) {
          this.publish(null);
          return null;
        }
        return this.rebuild(this.router.url);
      }),
    );
  }

  getCurrentUserAccess(): SimpleUserAccess | null {
    return this.state();
  }

  /** A menu child the user may open, or null (reference panel `getData(parent, child)`). */
  getData(parentLabel: string, childLabel: string): Observable<ComponentAccessChild | null> {
    return this.userAccess$.pipe(map(() => this.findChild(parentLabel, childLabel)));
  }

  /** The visible menu child for these labels, or null when hidden or unknown. */
  findChild(parentLabel: string, childLabel: string): ComponentAccessChild | null {
    const parent = this.baseTree()?.find((item) => item.label === parentLabel);
    return parent?.children.find((child) => child.label === childLabel) ?? null;
  }

  /**
   * May the user perform `action` on the menu page? Synchronous and signal-reactive (use it in
   * `computed()`):  simpleAccess.can(MENU_PERMISSIONS.transactions, 'Edit')
   */
  can(permission: RoutePermission, action: AccessName): boolean {
    return (
      this.findChild(permission.parentLabel, permission.childLabel)?.access.includes(action) ??
      false
    );
  }

  /** True when the label pair is a child of SIDE_MENU (whatever the user's rights). */
  isMenuEntry(permission: RoutePermission): boolean {
    return SIDE_MENU.some(
      (entry) =>
        'children' in entry &&
        entry.label === permission.parentLabel &&
        entry.children.some((child) => child.label === permission.childLabel),
    );
  }

  /**
   * Expands only the parent of the item matching `url` and sets the connector flags: children
   * above the active one show the line, the active one shows the elbow, the rest show neither.
   * A direct link has nothing to expand. Leaves the groups alone when nothing matches.
   */
  updateMenuVisibilityByRoute(url: string): void {
    const tree = this.state();
    if (!tree) {
      return;
    }
    const active = findActive(tree.componentAccess, url);
    this.setActive(active);
    if (!active) {
      return;
    }
    this.publish({ componentAccess: applyActive(tree.componentAccess, active) });
  }

  /** Expands or collapses one parent (sidebar accordion). */
  toggleParent(parentLabel: string): void {
    const tree = this.state();
    if (!tree) {
      return;
    }
    this.publish({
      componentAccess: tree.componentAccess.map((parent) =>
        parent.label === parentLabel ? { ...parent, expanded: !parent.expanded } : parent,
      ),
    });
  }

  /** Collapses every parent (sidebar collapsed to the icon rail). */
  collapseAll(): void {
    const tree = this.state();
    if (!tree) {
      return;
    }
    this.publish({
      componentAccess: tree.componentAccess.map((parent) =>
        parent.expanded ? { ...parent, expanded: false } : parent,
      ),
    });
  }

  private rebuild(url: string): SimpleUserAccess | null {
    const base = this.baseTree();
    if (base === null) {
      this.publish(null);
      return null;
    }
    const fresh = base.map((parent) => ({
      ...parent,
      children: parent.children.map((child) => ({ ...child, access: [...child.access] })),
    }));
    const active = findActive(fresh, url);
    this.setActive(active);
    // A page without a menu entry (profile, confirmation) opens no group: an expanded group
    // would read as the current section.
    const componentAccess = active
      ? applyActive(fresh, active)
      : fresh.map((parent) => ({ ...parent, expanded: false }));
    const tree: SimpleUserAccess = { componentAccess };
    this.publish(tree);
    return tree;
  }

  private publish(tree: SimpleUserAccess | null): void {
    this.state.set(tree);
    this.subject.next(tree);
    if (tree === null) {
      this.activeEntry.set(null);
    }
  }

  private setActive(active: ActiveMenuItem | null): void {
    const current = this.activeEntry();
    if (
      current?.parentLabel === active?.parentLabel &&
      current?.childLabel === active?.childLabel
    ) {
      return;
    }
    this.activeEntry.set(
      active ? { parentLabel: active.parentLabel, childLabel: active.childLabel } : null,
    );
  }

  private buildTree(): ComponentAccessParent[] {
    const parents: ComponentAccessParent[] = [];
    for (const entry of SIDE_MENU) {
      const { label, icon } = entry;
      if ('route' in entry) {
        if (this.userService.canViewPage(entry.viewPermission)) {
          parents.push({ label, icon, route: entry.route, expanded: false, children: [] });
        }
        continue;
      }
      const children = entry.children
        .filter((child) => this.userService.canViewPage(child.viewPermission))
        .map((child) => this.toAccessChild(child));
      if (children.length > 0) {
        parents.push({ label, icon, route: null, expanded: false, children });
      }
    }
    return parents;
  }

  private toAccessChild(child: SideMenuChild): ComponentAccessChild {
    const canWrite = this.userService.canWritePage(child.writePermission ?? child.viewPermission);
    const access = child.availableAccess.filter(
      (name) => name === 'View' || name === 'Export' || canWrite,
    );
    return { label: child.label, route: child.route, access, hideLine: false, hideArrow: false };
  }
}

/** The item whose route (or activeMatch prefix) is the longest prefix of the URL path. */
function findActive(parents: readonly ComponentAccessParent[], url: string): ActiveMenuItem | null {
  const path = url.split(/[?#]/)[0] || '/';
  let best: ActiveMenuItem | null = null;
  let bestLength = 0;
  const consider = (prefix: string, item: ActiveMenuItem): void => {
    if (matchesPrefix(path, prefix) && prefix.length > bestLength) {
      best = item;
      bestLength = prefix.length;
    }
  };
  for (const parent of parents) {
    if (parent.route) {
      consider(parent.route, { parentLabel: parent.label, childLabel: null });
    }
    for (const child of parent.children) {
      for (const prefix of [child.route, ...activeMatchOf(parent.label, child.label)]) {
        consider(prefix, { parentLabel: parent.label, childLabel: child.label });
      }
    }
  }
  return best;
}

function activeMatchOf(parentLabel: string, childLabel: string): readonly string[] {
  const parent = SIDE_MENU.find((entry) => entry.label === parentLabel);
  return parent && 'children' in parent
    ? (parent.children.find((child) => child.label === childLabel)?.activeMatch ?? [])
    : [];
}

function matchesPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`);
}

function applyActive(
  parents: readonly ComponentAccessParent[],
  active: ActiveMenuItem,
): ComponentAccessParent[] {
  return parents.map((parent) => {
    if (parent.label !== active.parentLabel) {
      return {
        ...parent,
        expanded: false,
        children: parent.children.map((child) => ({ ...child, hideLine: true, hideArrow: true })),
      };
    }
    const activeIndex = parent.children.findIndex((child) => child.label === active.childLabel);
    return {
      ...parent,
      expanded: parent.route === null,
      children: parent.children.map((child, index) => {
        if (index < activeIndex) {
          return { ...child, hideLine: false, hideArrow: true };
        }
        if (index === activeIndex) {
          return { ...child, hideLine: true, hideArrow: false };
        }
        return { ...child, hideLine: true, hideArrow: true };
      }),
    };
  });
}
