import {
  Component,
  Input,
  OnInit,
  OnDestroy,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  ViewChild,
  ElementRef,
  CUSTOM_ELEMENTS_SCHEMA,
  input,
  output
} from '@angular/core';

import { FormsModule } from '@angular/forms';
import { Subject} from 'rxjs';

export interface VmsTreeNode {
  id: string | number;
  label: string;
  icon?: string;
  type?: string;
  data?: any;
  children?: VmsTreeNode[];
  expanded?: boolean;
  selected?: boolean;
  disabled?: boolean;
  loading?: boolean;
  parent?: VmsTreeNode;
  level?: number;
}

export interface VmsTreeSelectEvent {
  node: VmsTreeNode;
  originalEvent?: Event;
}

export interface VmsTreeExpandEvent {
  node: VmsTreeNode;
  expanded: boolean;
  originalEvent?: Event;
}

export interface VmsTreeDropEvent {
  dragNode: VmsTreeNode;
  dropNode: VmsTreeNode;
  dropPosition: 'before' | 'after' | 'inside';
  accept: () => void;
  reject: () => void;
}

export interface VmsTreeViewConfig {
  showCheckboxes?: boolean;
  multiSelect?: boolean;
  draggable?: boolean;
  droppable?: boolean;
  showIcons?: boolean;
  showRoot?: boolean;
  filterMode?: 'lenient' | 'strict';
  selectionMode?: 'single' | 'multiple' | 'checkbox';
  expandMode?: 'single' | 'multiple';
  loadingIcon?: string;
  emptyMessage?: string;
  showSearch?: boolean;
  virtualScroll?: boolean;
  scrollHeight?: string;
}

@Component({
  selector: 'vms-tree-view',
  standalone: true,
  imports: [FormsModule],
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="vms-tree-view" [class.vms-tree-view--draggable]="config.draggable">
      <!-- Search Input -->
      @if (config.showSearch) {
        <div class="vms-tree-view__search">
          <div class="vms-tree-view__search-wrapper">
            <i class="vms-tree-view__search-icon" aria-hidden="true">🔍</i>
            <input
              #searchInput
              type="text"
              class="vms-tree-view__search-input"
              [placeholder]="searchPlaceholder()"
              [(ngModel)]="searchTerm"
              (input)="onSearch($event)"
              [attr.aria-label]="'Search tree items'"
              />
            @if (searchTerm) {
              <button
                class="vms-tree-view__search-clear"
                (click)="clearSearch()"
                [attr.aria-label]="'Clear search'"
                >
                ✕
              </button>
            }
          </div>
        </div>
      }
    
      <!-- Tree Content -->
      <div
        class="vms-tree-view__content"
        [style.height]="config.scrollHeight || 'auto'"
        [style.overflow-y]="config.virtualScroll ? 'auto' : 'visible'"
        >
        <!-- Loading State -->
        @if (loading()) {
          <div
            class="vms-tree-view__loading"
            role="status"
            [attr.aria-label]="'Loading tree data'"
            >
            <div class="vms-tree-view__loading-spinner"></div>
            <span>Loading...</span>
          </div>
        }
    
        <!-- Empty State -->
        @if (!loading() && (!filteredNodes || filteredNodes.length === 0)) {
          <div
            class="vms-tree-view__empty"
            role="status"
            >
            <div class="vms-tree-view__empty-icon">🌳</div>
            <div class="vms-tree-view__empty-title">
              {{ searchTerm ? 'No matching items found' : (config.emptyMessage || 'No items available') }}
            </div>
            @if (searchTerm) {
              <div class="vms-tree-view__empty-subtitle">
                Try adjusting your search criteria
              </div>
            }
          </div>
        }
    
        <!-- Tree Nodes -->
        @if (!loading() && filteredNodes && filteredNodes.length > 0) {
          <div
            class="vms-tree-view__nodes"
            role="tree"
            [attr.aria-multiselectable]="config.multiSelect || config.selectionMode === 'multiple'"
            >
            @for (node of filteredNodes; track trackByNode($index, node)) {
              <div
                class="vms-tree-view__node"
                [class.vms-tree-view__node--selected]="node.selected"
                [class.vms-tree-view__node--disabled]="node.disabled"
                [class.vms-tree-view__node--has-children]="hasChildren(node)"
                [class.vms-tree-view__node--expanded]="node.expanded"
                [class.vms-tree-view__node--loading]="node.loading"
                [style.padding-left.px]="(node.level || 0) * 20 + 12"
                role="treeitem"
                [attr.aria-expanded]="hasChildren(node) ? node.expanded : null"
                [attr.aria-selected]="node.selected"
                [attr.aria-disabled]="node.disabled"
                [attr.aria-level]="(node.level || 0) + 1"
                [attr.tabindex]="node.disabled ? -1 : 0"
                (click)="onNodeClick(node, $event)"
                (keydown)="onNodeKeyDown(node, $event)"
                (dragstart)="onDragStart(node, $event)"
                (dragover)="onDragOver(node, $event)"
                (drop)="onDrop(node, $event)"
                [draggable]="config.draggable && !node.disabled"
                >
                <!-- Expand/Collapse Toggle -->
                @if (hasChildren(node)) {
                  <button
                    class="vms-tree-view__node-toggle"
                    (click)="toggleNode(node, $event)"
                    [attr.aria-label]="node.expanded ? 'Collapse' : 'Expand'"
                    [disabled]="node.disabled"
                    >
                    <i [class]="getToggleIcon(node)" aria-hidden="true"></i>
                  </button>
                }
                @if (!hasChildren(node)) {
                  <span
                    class="vms-tree-view__node-spacer"
                  ></span>
                }
                <!-- Checkbox -->
                @if (config.showCheckboxes) {
                  <input
                    type="checkbox"
                    class="vms-tree-view__node-checkbox"
                    [checked]="node.selected"
                    [disabled]="node.disabled"
                    (change)="onCheckboxChange(node, $event)"
                    (click)="$event.stopPropagation()"
                    [attr.aria-label]="'Select ' + node.label"
                    />
                }
                <!-- Icon -->
                @if (config.showIcons && node.icon) {
                  <i
                    class="vms-tree-view__node-icon"
                    [class]="node.icon"
                    aria-hidden="true"
                  ></i>
                }
                <!-- Loading Indicator -->
                @if (node.loading) {
                  <div
                    class="vms-tree-view__node-loading"
                    [attr.aria-label]="'Loading ' + node.label"
                    >
                    <div class="vms-tree-view__node-loading-spinner"></div>
                  </div>
                }
                <!-- Label -->
                <span class="vms-tree-view__node-label">{{ node.label }}</span>
                <!-- Actions -->
                @if (!node.disabled) {
                  <div class="vms-tree-view__node-actions">
                    @if (allowEdit()) {
                      <button
                        class="vms-tree-view__node-action"
                        (click)="onEditNode(node, $event)"
                        [attr.aria-label]="'Edit ' + node.label"
                        >
                        ✏️
                      </button>
                    }
                    @if (allowDelete()) {
                      <button
                        class="vms-tree-view__node-action vms-tree-view__node-action--danger"
                        (click)="onDeleteNode(node, $event)"
                        [attr.aria-label]="'Delete ' + node.label"
                        >
                        🗑️
                      </button>
                    }
                  </div>
                }
              </div>
              <!-- Child Nodes -->
              @if (node.expanded && node.children) {
                @for (childNode of node.children; track trackByNode($index, childNode)) {
                  <div
                    class="vms-tree-view__node"
                    [class.vms-tree-view__node--selected]="childNode.selected"
                    [class.vms-tree-view__node--disabled]="childNode.disabled"
                    [class.vms-tree-view__node--has-children]="hasChildren(childNode)"
                    [class.vms-tree-view__node--expanded]="childNode.expanded"
                    [class.vms-tree-view__node--loading]="childNode.loading"
                    [style.padding-left.px]="(childNode.level || 0) * 20 + 12"
                    role="treeitem"
                    [attr.aria-expanded]="hasChildren(childNode) ? childNode.expanded : null"
                    [attr.aria-selected]="childNode.selected"
                    [attr.aria-disabled]="childNode.disabled"
                    [attr.aria-level]="(childNode.level || 0) + 1"
                    [attr.tabindex]="childNode.disabled ? -1 : 0"
                    (click)="onNodeClick(childNode, $event)"
                    (keydown)="onNodeKeyDown(childNode, $event)"
                    (dragstart)="onDragStart(childNode, $event)"
                    (dragover)="onDragOver(childNode, $event)"
                    (drop)="onDrop(childNode, $event)"
                    [draggable]="config.draggable && !childNode.disabled"
                    >
                    @if (hasChildren(childNode)) {
                      <button
                        class="vms-tree-view__node-toggle"
                        (click)="toggleNode(childNode, $event)"
                        [attr.aria-label]="childNode.expanded ? 'Collapse' : 'Expand'"
                        [disabled]="childNode.disabled"
                        >
                        <i [class]="getToggleIcon(childNode)" aria-hidden="true"></i>
                      </button>
                    }
                    @if (!hasChildren(childNode)) {
                      <span
                        class="vms-tree-view__node-spacer"
                      ></span>
                    }
                    @if (config.showCheckboxes) {
                      <input
                        type="checkbox"
                        class="vms-tree-view__node-checkbox"
                        [checked]="childNode.selected"
                        [disabled]="childNode.disabled"
                        (change)="onCheckboxChange(childNode, $event)"
                        (click)="$event.stopPropagation()"
                        [attr.aria-label]="'Select ' + childNode.label"
                        />
                    }
                    @if (config.showIcons && childNode.icon) {
                      <i
                        class="vms-tree-view__node-icon"
                        [class]="childNode.icon"
                        aria-hidden="true"
                      ></i>
                    }
                    @if (childNode.loading) {
                      <div
                        class="vms-tree-view__node-loading"
                        [attr.aria-label]="'Loading ' + childNode.label"
                        >
                        <div class="vms-tree-view__node-loading-spinner"></div>
                      </div>
                    }
                    <span class="vms-tree-view__node-label">{{ childNode.label }}</span>
                    @if (!childNode.disabled) {
                      <div class="vms-tree-view__node-actions">
                        @if (allowEdit()) {
                          <button
                            class="vms-tree-view__node-action"
                            (click)="onEditNode(childNode, $event)"
                            [attr.aria-label]="'Edit ' + childNode.label"
                            >
                            ✏️
                          </button>
                        }
                        @if (allowDelete()) {
                          <button
                            class="vms-tree-view__node-action vms-tree-view__node-action--danger"
                            (click)="onDeleteNode(childNode, $event)"
                            [attr.aria-label]="'Delete ' + childNode.label"
                            >
                            🗑️
                          </button>
                        }
                      </div>
                    }
                  </div>
                }
              }
            }
          </div>
        }
      </div>
    </div>
    `,
  styleUrl: './vms-tree-view.component.scss'
})
export class VmsTreeViewComponent implements OnInit, OnDestroy {
  readonly nodes = input<VmsTreeNode[]>([]);
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (initializeDefaults() merges defaults into this in place.)
  @Input() config: VmsTreeViewConfig = {};
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (clearSelection() reassigns this to []; selectNode/unselectNode push/splice it.)
  @Input() selectedNodes: VmsTreeNode[] = [];
  readonly searchPlaceholder = input('Search...');
  readonly loading = input(false);
  readonly allowEdit = input(false);
  readonly allowDelete = input(false);

  readonly nodeSelect = output<VmsTreeSelectEvent>();
  readonly nodeUnselect = output<VmsTreeSelectEvent>();
  readonly nodeExpand = output<VmsTreeExpandEvent>();
  readonly nodeCollapse = output<VmsTreeExpandEvent>();
  readonly nodeDrop = output<VmsTreeDropEvent>();
  readonly nodeEdit = output<VmsTreeNode>();
  readonly nodeDelete = output<VmsTreeNode>();
  readonly searchChange = output<string>();

  @ViewChild('searchInput') searchInput!: ElementRef<HTMLInputElement>;

  searchTerm = '';
  filteredNodes: VmsTreeNode[] = [];
  draggedNode: VmsTreeNode | null = null;
  private readonly destroy$ = new Subject<void>();

  constructor(private readonly cdr: ChangeDetectorRef) {}

  ngOnInit(): void {
    this.initializeDefaults();
    this.prepareNodes();
    this.filterNodes();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  private initializeDefaults(): void {
    this.config = {
      showCheckboxes: false,
      multiSelect: false,
      draggable: false,
      droppable: false,
      showIcons: true,
      showRoot: true,
      filterMode: 'lenient',
      selectionMode: 'single',
      expandMode: 'multiple',
      loadingIcon: '⏳',
      emptyMessage: 'No items available',
      showSearch: true,
      virtualScroll: false,
      scrollHeight: '400px',
      ...this.config
    };
  }

  private prepareNodes(): void {
    this.nodes().forEach(node => this.prepareNode(node, null, 0));
  }

  private prepareNode(node: VmsTreeNode, parent: VmsTreeNode | null, level: number): void {
    node.parent = parent ?? undefined;
    node.level = level;
    node.expanded = node.expanded ?? false;
    node.selected = node.selected ?? false;
    node.disabled = node.disabled ?? false;
    node.loading = node.loading ?? false;

    if (node.children) {
      node.children.forEach(child => this.prepareNode(child, node, level + 1));
    }
  }

  private filterNodes(): void {
    if (!this.searchTerm) {
      this.filteredNodes = [...this.nodes()];
    } else {
      this.filteredNodes = this.nodes().filter(node => 
        this.matchesSearch(node, this.searchTerm)
      );
    }
    this.cdr.markForCheck();
  }

  private matchesSearch(node: VmsTreeNode, term: string): boolean {
    const matches = node.label.toLowerCase().includes(term.toLowerCase());
    
    if (this.config.filterMode === 'strict') {
      return matches;
    }

    // Lenient mode: include node if it matches or any descendant matches
    if (matches) return true;
    
    if (node.children) {
      return node.children.some(child => this.matchesSearch(child, term));
    }
    
    return false;
  }

  onSearch(event: Event): void {
    const target = event.target as HTMLInputElement;
    this.searchTerm = target.value;
    this.searchChange.emit(this.searchTerm);
    this.filterNodes();
  }

  clearSearch(): void {
    this.searchTerm = '';
    this.searchChange.emit(this.searchTerm);
    this.filterNodes();
    if (this.searchInput) {
      this.searchInput.nativeElement.focus();
    }
  }

  hasChildren(node: VmsTreeNode): boolean {
    return !!(node.children && node.children.length > 0);
  }

  getToggleIcon(node: VmsTreeNode): string {
    if (node.loading) return 'vms-tree-view__toggle-loading';
    return node.expanded ? 'vms-tree-view__toggle-expanded' : 'vms-tree-view__toggle-collapsed';
  }

  onNodeClick(node: VmsTreeNode, event: Event): void {
    if (node.disabled) return;

    event.stopPropagation();

    if (this.config.selectionMode === 'single' || !this.config.multiSelect) {
      this.clearSelection();
      this.selectNode(node);
    } else {
      this.toggleSelection(node);
    }

    this.nodeSelect.emit({ node, originalEvent: event });
  }

  onNodeKeyDown(node: VmsTreeNode, event: KeyboardEvent): void {
    if (node.disabled) return;

    switch (event.key) {
      case 'Enter':
      case ' ':
        event.preventDefault();
        this.onNodeClick(node, event);
        break;
      case 'ArrowRight':
        if (this.hasChildren(node) && !node.expanded) {
          event.preventDefault();
          this.expandNode(node);
        }
        break;
      case 'ArrowLeft':
        if (this.hasChildren(node) && node.expanded) {
          event.preventDefault();
          this.collapseNode(node);
        }
        break;
    }
  }

  toggleNode(node: VmsTreeNode, event: Event): void {
    event.stopPropagation();
    
    if (node.expanded) {
      this.collapseNode(node);
    } else {
      this.expandNode(node);
    }
  }

  expandNode(node: VmsTreeNode): void {
    if (this.config.expandMode === 'single') {
      this.collapseAllNodes();
    }

    node.expanded = true;
    this.nodeExpand.emit({ node, expanded: true });
    this.cdr.markForCheck();
  }

  collapseNode(node: VmsTreeNode): void {
    node.expanded = false;
    this.nodeCollapse.emit({ node, expanded: false });
    this.cdr.markForCheck();
  }

  private collapseAllNodes(): void {
    this.nodes().forEach(node => this.collapseNodeRecursive(node));
  }

  private collapseNodeRecursive(node: VmsTreeNode): void {
    node.expanded = false;
    if (node.children) {
      node.children.forEach(child => this.collapseNodeRecursive(child));
    }
  }

  onCheckboxChange(node: VmsTreeNode, event: Event): void {
    event.stopPropagation();
    
    const target = event.target as HTMLInputElement;
    if (target.checked) {
      this.selectNode(node);
    } else {
      this.unselectNode(node);
    }
  }

  private selectNode(node: VmsTreeNode): void {
    node.selected = true;
    if (!this.selectedNodes.includes(node)) {
      this.selectedNodes.push(node);
    }
    this.cdr.markForCheck();
  }

  private unselectNode(node: VmsTreeNode): void {
    node.selected = false;
    const index = this.selectedNodes.indexOf(node);
    if (index > -1) {
      this.selectedNodes.splice(index, 1);
    }
    this.nodeUnselect.emit({ node });
    this.cdr.markForCheck();
  }

  private toggleSelection(node: VmsTreeNode): void {
    if (node.selected) {
      this.unselectNode(node);
    } else {
      this.selectNode(node);
    }
  }

  private clearSelection(): void {
    this.selectedNodes.forEach(node => {
      node.selected = false;
    });
    this.selectedNodes = [];
  }

  onDragStart(node: VmsTreeNode, event: DragEvent): void {
    if (!this.config.draggable || node.disabled) {
      event.preventDefault();
      return;
    }

    this.draggedNode = node;
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', node.label);
    }
  }

  onDragOver(node: VmsTreeNode, event: DragEvent): void {
    if (!this.config.droppable || !this.draggedNode || node.disabled) {
      return;
    }

    event.preventDefault();
    event.dataTransfer!.dropEffect = 'move';
  }

  onDrop(node: VmsTreeNode, event: DragEvent): void {
    if (!this.config.droppable || !this.draggedNode || node.disabled) {
      return;
    }

    event.preventDefault();

    const dropEvent: VmsTreeDropEvent = {
      dragNode: this.draggedNode,
      dropNode: node,
      dropPosition: 'inside', // Simplified for now
      accept: () => {
        // Implementation would move the node
        console.log('Drop accepted');
      },
      reject: () => {
        console.log('Drop rejected');
      }
    };

    this.nodeDrop.emit(dropEvent);
    this.draggedNode = null;
  }

  onEditNode(node: VmsTreeNode, event: Event): void {
    event.stopPropagation();
    this.nodeEdit.emit(node);
  }

  onDeleteNode(node: VmsTreeNode, event: Event): void {
    event.stopPropagation();
    this.nodeDelete.emit(node);
  }

  trackByNode(index: number, node: VmsTreeNode): any {
    return node.id;
  }

  // Public API methods
  expandAll(): void {
    this.nodes().forEach(node => this.expandNodeRecursive(node));
    this.cdr.markForCheck();
  }

  collapseAll(): void {
    this.collapseAllNodes();
    this.cdr.markForCheck();
  }

  private expandNodeRecursive(node: VmsTreeNode): void {
    node.expanded = true;
    if (node.children) {
      node.children.forEach(child => this.expandNodeRecursive(child));
    }
  }

  selectAll(): void {
    this.clearSelection();
    this.nodes().forEach(node => this.selectNodeRecursive(node));
    this.cdr.markForCheck();
  }

  private selectNodeRecursive(node: VmsTreeNode): void {
    if (!node.disabled) {
      this.selectNode(node);
    }
    if (node.children) {
      node.children.forEach(child => this.selectNodeRecursive(child));
    }
  }

  unselectAll(): void {
    this.clearSelection();
    this.cdr.markForCheck();
  }

  getSelectedNodes(): VmsTreeNode[] {
    return [...this.selectedNodes];
  }

  findNodeById(id: string | number): VmsTreeNode | null {
    return this.findNodeRecursive(this.nodes(), id);
  }

  private findNodeRecursive(nodes: VmsTreeNode[], id: string | number): VmsTreeNode | null {
    for (const node of nodes) {
      if (node.id === id) {
        return node;
      }
      if (node.children) {
        const found = this.findNodeRecursive(node.children, id);
        if (found) {
          return found;
        }
      }
    }
    return null;
  }
}
