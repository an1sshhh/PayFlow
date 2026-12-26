
import {
  Component,
  OnInit,
  ElementRef,
  HostListener,
  Inject,
  PLATFORM_ID,
  inject,
  ChangeDetectorRef,
  output
} from "@angular/core";
import {
  trigger,
  state,
  style,
  transition,
  animate,
} from "@angular/animations";
import { SimpleAccessService } from "../../shared/services/simpleaccess.service";
import { NavigationEnd, Router, RouterModule } from "@angular/router";
import { CommonModule } from "@angular/common";
import { environment } from "../../../environments/environment";
import * as  data from   "../../../version.json"
interface MenuItem {
  label: string;
  icon?: string;
  expanded: boolean;
  route?: string;
  hideLine?: boolean;
  hideArrow?: boolean;
  children?: MenuItem[];
  type?: string;
}

@Component({
  selector: "app-sidebar",
  templateUrl: "./sidebar.component.html",
  styleUrls: ["./sidebar.component.css"],
  standalone: true,
  imports: [CommonModule, RouterModule],
  animations: [
    trigger("submenu", [
      state(
        "collapsed",
        style({ height: "0", overflow: "hidden", opacity: 0 })
      ),
      state("expanded", style({ height: "*", overflow: "hidden", opacity: 1 })),
      transition("collapsed <=> expanded", [
        animate("200ms cubic-bezier(0.4,0.0,0.2,1)"),
      ]),
    ]),
    trigger("sidebarCollapse", [
      state("collapsed", style({ width: "110px" })),
      state("expanded", style({ width: "300px" })),
      transition("collapsed <=> expanded", [
        animate("300ms cubic-bezier(0.4,0.0,0.2,1)"),
      ]),
    ]),
    trigger("dropdownFade", [
      state(
        "hidden",
        style({
          opacity: 0,
          transform: "translateY(-10px)",
          visibility: "hidden",
        })
      ),
      state(
        "visible",
        style({
          opacity: 1,
          transform: "translateY(0)",
          visibility: "visible",
        })
      ),
      transition("hidden <=> visible", [animate("200ms ease-out")]),
    ]),
  ],
})
export class SidebarComponent implements OnInit {
  private readonly simpleAccessService = inject(SimpleAccessService);

  isCollapsed = false;
  activeDropdown: MenuItem | null = null; // Track which menu item has dropdown open
  activeNestedDropdown: MenuItem | null = null; // Track which nested menu item has dropdown open
  dropdownPosition: "down" | "up" = "down"; // Track dropdown position
  API_URL = environment.apiUrl;
  version = (data as any).default ?? data;

  menu: MenuItem[] = [];
  readonly sidebarToggle = output<boolean>();


  private readonly elementRef: ElementRef = inject(ElementRef)
  private readonly router: Router = inject(Router);
  isLoader = true;
  constructor(
    @Inject(PLATFORM_ID) private readonly platformId: Object, private readonly cd: ChangeDetectorRef
  ) { }

  ngOnInit() {
    this.simpleAccessService.loadUserAccess().subscribe((res: any) => {
      const componentAccess = res?.componentAccess || [];

      this.menu = this.mapComponentAccessToMenuItem(componentAccess);
      if (this.menu.length > 0) {
        this.isLoader = false;
        this.sidebarToggle.emit(false);
      } else {
        this.sidebarToggle.emit(true);
        this.isLoader = true;
      }
      this.cd.detectChanges(); // Ensure view updates after menu change
    });

    // Call on initial load
    this.updateMenuVisibilityByRoute(this.router.url);
    // Listen for route changes
    this.router.events.subscribe((event) => {
      if (event instanceof NavigationEnd) {
        this.updateMenuVisibilityByRoute(event.urlAfterRedirects);
      }
    });
  }

   onLogoError(event: any) {
  event.target.src = event.target.classList.contains('collapsed-logo') ? '/brand/favicon.svg' : '/brand/logo-on-dark.svg';
}

  toggle(item: MenuItem, event?: Event) {
    if (event) {
      event.stopPropagation();
      event.preventDefault();
    }

    // Toggle menu item functionality

    if (this.isCollapsed && item?.children) {
      // In collapsed state, show dropdown
      if (this.activeDropdown === item) {
        this.activeDropdown = null; // Close if same item clicked
        this.activeNestedDropdown = null; // Close nested dropdown too
      } else {
        this.activeDropdown = item; // Open dropdown for this item
        this.activeNestedDropdown = null; // Close any open nested dropdown

        // Calculate dropdown position based on available space (only for mouse events)
        if (event && event instanceof MouseEvent) {
          this.calculateDropdownPosition(event);
        }
      }
    } else if (!this.isCollapsed && item?.children) {
      // In expanded state, toggle submenu normally
      item.expanded = !item.expanded;
    } else if (this.isCollapsed && !item?.children) {
      // In collapsed state, if clicked item has no children, navigate to route
      // The route navigation will be handled by routerLink in template
    }
  }

  // Toggle nested dropdown for items with children in the dropdown
  toggleNestedDropdown(item: MenuItem, event?: Event) {
    if (event) {
      event.stopPropagation();
      event.preventDefault();
    }

    // Toggle nested dropdown functionality

    if (item?.children) {
      if (this.activeNestedDropdown === item) {
        this.activeNestedDropdown = null; // Close if same item clicked
      } else {
        this.activeNestedDropdown = item; // Open nested dropdown for this item
      }

      // Recalculate dropdown position after nested dropdown change (only for mouse events)
      // We need to wait for the DOM to update before recalculating
      setTimeout(() => {
        if (event && event instanceof MouseEvent) {
          this.calculateDropdownPosition(event);
        }
      }, 0);
    } else {
      // If no children, close dropdown and navigate
      this.closeDropdown();
    }
  }

  toggleSidebar() {
    this.isCollapsed = !this.isCollapsed;
    // Close any open dropdown when toggling sidebar
    this.activeDropdown = null;
    this.activeNestedDropdown = null;
    // Collapse all expanded items when sidebar is collapsed
    if (this.isCollapsed) {
      this.collapseAllMenuItems();
    }
  }

  private collapseAllMenuItems() {
    const collapseRecursive = (items: MenuItem[]) => {
      items.forEach((item) => {
        if (item.expanded) {
          item.expanded = false;
        }
        if (item.children) {
          collapseRecursive(item.children);
        }
      });
    };
    collapseRecursive(this.menu);
  }

  /**
   * Updates hideLine and hideArrow for all menu items based on the given route.
   * - Items above the matched item: hideArrow: true, hideLine: false
   * - Matched item: hideArrow: false, hideLine: true
   * - Parent(s) below the matched item: hideArrow: true, hideLine: true
   */
  updateMenuVisibilityByRoute(route: string | undefined): void {
    // Early return if route is undefined or empty
    if (!route) {
      return;
    }
    // Flatten menu with parent/child info
    const flat: Array<{
      item: MenuItem;
      parent: MenuItem | null;
      idx: number;
      level: number;
    }> = [];
    const flatten = (
      items: MenuItem[],
      parent: MenuItem | null = null,
      level: number = 0
    ) => {
      for (const item of items) {
        flat.push({ item, parent, idx: flat.length, level });
        if (item.children) flatten(item.children, item, level + 1);
      }
    };
    flatten(this.menu);

    // Find the index and level of the matched item
    const matchIdx = flat.findIndex((f) => f.item.route === route);
    if (matchIdx === -1) return;
    const match = flat[matchIdx];

    // Set expanded = false for all items first
    flat.forEach((f) => {
      if ("expanded" in f.item) f.item.expanded = false;
    });

    // Helper to walk up the ancestor chain and set lines/arrows for all levels
    function setLinesForAncestors(item: MenuItem, parent: MenuItem | null) {
      if (!parent?.children) return;
      const siblings = parent.children;
      const idx = siblings.findIndex((s: MenuItem) => s === item);
      for (let i = 0; i < siblings.length; i++) {
        const sib = siblings[i];
        if ("hideLine" in sib && "hideArrow" in sib) {
          if (sib === item) {
            sib.hideLine = true;
            sib.hideArrow = false;
          } else if (i < idx) {
            sib.hideLine = false;
            sib.hideArrow = true;
          } else {
            sib.hideLine = true;
            sib.hideArrow = true;
          }
        }
      }
      // Set parent arrow/line
      if ("hideArrow" in parent) parent.hideArrow = false;
      if ("hideLine" in parent) parent.hideLine = true;
      // Set expanded true for parent
      if ("expanded" in parent) parent.expanded = true;
      // Recurse up
      const parentFlat = flat.find((x) => x.item === parent);
      if (parentFlat) setLinesForAncestors(parent, parentFlat.parent);
    }

    // 1. Set lines/arrows for all ancestors and siblings above selected item
    setLinesForAncestors(match.item, match.parent);

    // 2. Set expanded true for the matched item (if it has expanded)
    if ("expanded" in match.item) match.item.expanded = true;

    // 3. For all other items (not in ancestor chain), set hideLine: true, hideArrow: true
    // Build a set of all items in the ancestor chain and their siblings
    const ancestorItems = new Set<MenuItem>();
    let current: {
      item: MenuItem;
      parent: MenuItem | null;
      idx: number;
      level: number;
    } | null = match;
    while (current) {
      ancestorItems.add(current.item);
      if (current.parent?.children) {
        for (const sib of current.parent.children) ancestorItems.add(sib);
      }
      const parentFlat = flat.find((x) => x.item === current!.parent);
      current = parentFlat || null;
    }
    flat.forEach((f) => {
      if (
        !ancestorItems.has(f.item) &&
        "hideLine" in f.item &&
        "hideArrow" in f.item
      ) {
        f.item.hideLine = true;
        f.item.hideArrow = true;
      }
    });

    // Close dropdown if sidebar is collapsed
    if (this.isCollapsed) {
      this.closeDropdown();
    }
  }

  // Close dropdown when clicking outside
  closeDropdown() {
    this.activeDropdown = null;
    this.activeNestedDropdown = null;
  }

  // Calculate dropdown position based on available space
  private calculateDropdownPosition(event: MouseEvent) {
    const targetElement = event.target as HTMLElement;
    const menuItem = targetElement.closest(".submenu-toggle");

    if (menuItem) {
      const rect = menuItem.getBoundingClientRect();
      const viewportHeight = window.innerHeight;

      // Calculate dropdown height based on number of items
      const dropdownHeight = this.calculateDropdownHeight();
      const spaceBelow = viewportHeight - rect.bottom;
      const spaceAbove = rect.top;

      // If there's not enough space below and there's more space above, position upward
      if (spaceBelow < dropdownHeight && spaceAbove > spaceBelow) {
        this.dropdownPosition = "up";
      } else {
        this.dropdownPosition = "down";
      }
    } else {
      this.dropdownPosition = "down"; // default
    }
  }

  // Calculate dynamic dropdown height based on number of items
  private mapComponentAccessToMenuItem(componentAccess: any[]): MenuItem[] {
    return componentAccess.map(item => {
      const label = item.label || item.name || '';
      const children = item.children ? this.mapComponentAccessToMenuItemChildren(item.children) : undefined;
      // A lone child named after its parent becomes a direct link instead of a sub-menu.
      const directRoute = children?.length === 1 && children[0].label === label ? children[0].route : undefined;
      return {
        label,
        icon: item.icon,
        expanded: item.expanded || false,
        route: directRoute,
        children: directRoute ? undefined : children,
      };
    });
  }

  // Calculate dynamic dropdown height based on number of items
  private mapComponentAccessToMenuItemChildren(componentAccess: any[]): MenuItem[] {
    return componentAccess.map(item => ({
      label: item.label || item.name || '',
      hideLine: item.hideLine,
      hideArrow: item.hideArrow,
      route: item.route,
      expanded: item.expanded || false,
      children: undefined,
      access: item.access
    }));
  }


  private calculateDropdownHeight(): number {
    if (!this.activeDropdown?.children) {
      return 100; // minimum height
    }

    const headerHeight = 32; // dropdown header height
    const itemHeight = 40; // approximate height per menu item
    const padding = 10; // top and bottom padding
    const maxHeight = 400; // maximum allowed height from CSS

    let totalItems = 0;

    // Count all items including nested ones
    const countItems = (items: any[]): number => {
      let count = 0;
      for (const item of items) {
        count++; // Count the item itself
        if (item.children?.length && this.activeNestedDropdown === item) {
          count += item.children.length; // Count nested items if expanded
        }
      }
      return count;
    };

    totalItems = countItems(this.activeDropdown.children);

    const calculatedHeight = headerHeight + totalItems * itemHeight + padding;

    // Return the smaller of calculated height or max height
    return Math.min(calculatedHeight, maxHeight);
  }

  // Listen for clicks outside the sidebar component
  @HostListener("document:click", ["$event"])
  onDocumentClick(event: MouseEvent) {
    // Check if the click is outside the sidebar component
    if (!this.elementRef.nativeElement.contains(event.target as Node)) {
      // Close dropdowns when clicking outside
      if (this.activeDropdown || this.activeNestedDropdown) {
        this.closeDropdown();
      }
    }
  }
}



