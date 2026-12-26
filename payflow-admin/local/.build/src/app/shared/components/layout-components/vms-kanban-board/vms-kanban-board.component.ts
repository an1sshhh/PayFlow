import { Component, OnInit, OnDestroy, input, output } from '@angular/core';

import { FormsModule } from '@angular/forms';

export interface KanbanColumn {
  id: string | number;
  title: string;
  color?: string;
  limit?: number;
  collapsed?: boolean;
}

export interface KanbanCard {
  id: string | number;
  title: string;
  description?: string;
  columnId: string | number;
  position: number;
  tags?: string[];
  assignee?: string;
  priority?: 'low' | 'medium' | 'high' | 'urgent';
  dueDate?: Date | string;
  color?: string;
  metadata?: { [key: string]: any };
}

export interface KanbanDragEvent {
  card: KanbanCard;
  fromColumn: string | number;
  toColumn: string | number;
  fromPosition: number;
  toPosition: number;
}

@Component({
  selector: 'vms-kanban-board',
  standalone: true,
  imports: [FormsModule],
  template: `
    <div class="vms-kanban-board" [class.readonly]="readonly()">
      <!-- Board Header -->
      @if (showHeader()) {
        <div class="board-header">
          <div class="board-title">
            <h2>{{ title() }}</h2>
            @if (subtitle()) {
              <span class="board-subtitle">{{ subtitle() }}</span>
            }
          </div>
          @if (showActions()) {
            <div class="board-actions">
              @if (allowAddColumn()) {
                <button
                  class="add-column-btn"
                  (click)="showAddColumnForm = !showAddColumnForm"
                  [attr.aria-label]="'Add new column'">
                  + Add Column
                </button>
              }
              <button
                class="board-settings-btn"
                (click)="onBoardSettings()"
                [attr.aria-label]="'Board settings'">
                ⚙️
              </button>
            </div>
          }
        </div>
      }
    
      <!-- Add Column Form -->
      @if (showAddColumnForm) {
        <div class="add-column-form">
          <input
            type="text"
            [(ngModel)]="newColumnTitle"
            placeholder="Column title"
            class="column-title-input"
            (keydown.enter)="addColumn()"
            (keydown.escape)="cancelAddColumn()"
            #columnInput>
          <div class="form-actions">
            <button class="save-btn" (click)="addColumn()" [disabled]="!newColumnTitle.trim()">Add</button>
            <button class="cancel-btn" (click)="cancelAddColumn()">Cancel</button>
          </div>
        </div>
      }
    
      <!-- Kanban Columns -->
      <div class="kanban-columns" [style.grid-template-columns]="getGridColumns()">
        @for (column of columns(); track trackByColumn($index, column)) {
          <div
            class="kanban-column"
            [class.collapsed]="column.collapsed"
            [class.over-limit]="isOverLimit(column)"
            [style.--column-color]="column.color || '#e5e7eb'"
            (dragover)="onDragOver($event, column)"
            (drop)="onDrop($event, column)"
            [attr.data-column-id]="column.id">
            <!-- Column Header -->
            <div class="column-header">
              <div class="column-title-section">
                <h3 class="column-title" [title]="column.title">
                  {{ column.title }}
                </h3>
                <span class="card-count">{{ getColumnCards(column.id).length }}</span>
                @if (column.limit) {
                  <span class="limit-indicator">
                    / {{ column.limit }}
                  </span>
                }
              </div>
              <div class="column-actions">
                <button
                  class="collapse-btn"
                  (click)="toggleColumn(column)"
                  [attr.aria-label]="(column.collapsed ? 'Expand' : 'Collapse') + ' column'">
                  {{ column.collapsed ? '▶' : '▼' }}
                </button>
                @if (!readonly()) {
                  <div class="column-menu">
                    <button
                      class="menu-trigger"
                      (click)="toggleColumnMenu(column.id)"
                      [attr.aria-label]="'Column menu for ' + column.title">
                      ⋯
                    </button>
                    @if (activeColumnMenu === column.id) {
                      <div class="menu-dropdown">
                        <button (click)="editColumn(column)">Edit</button>
                        <button (click)="deleteColumn(column)" class="delete-option">Delete</button>
                      </div>
                    }
                  </div>
                }
              </div>
            </div>
            <!-- Column Content -->
            @if (!column.collapsed) {
              <div class="column-content">
                <!-- Add Card Button -->
                @if (allowAddCard() && !readonly()) {
                  <button
                    class="add-card-btn"
                    (click)="startAddCard(column.id)"
                    [attr.aria-label]="'Add card to ' + column.title">
                    + Add Card
                  </button>
                }
                <!-- Add Card Form -->
                @if (activeAddCardColumn === column.id) {
                  <div class="add-card-form">
                    <textarea
                      [(ngModel)]="newCardTitle"
                      placeholder="Enter card title... (Ctrl+Enter to add)"
                      class="card-title-input"
                      rows="3"
                      (keydown)="onCardInputKeydown(column.id, $event)"
                      (keydown.escape)="cancelAddCard()"
                    #cardInput></textarea>
                    <div class="form-actions">
                      <button class="save-btn" (click)="addCard(column.id)" [disabled]="!newCardTitle.trim()">Add</button>
                      <button class="cancel-btn" (click)="cancelAddCard()">Cancel</button>
                    </div>
                  </div>
                }
                <!-- Cards -->
                <div class="cards-container">
                  @for (card of getColumnCards(column.id); track trackByCard($index, card)) {
                    <div
                      class="kanban-card"
                      [class]="getCardClasses(card)"
                      [style.--card-color]="card.color || '#ffffff'"
                      [draggable]="dragAndDrop() && !readonly()"
                      (dragstart)="onDragStart($event, card)"
                      (dragend)="onDragEnd($event)"
                      (click)="onCardClick(card)"
                      [attr.data-card-id]="card.id"
                      [attr.aria-label]="getCardAriaLabel(card)">
                      <!-- Card Header -->
                      @if (card.priority || card.assignee) {
                        <div class="card-header">
                          @if (card.priority) {
                            <div class="card-priority" [class]="'priority-' + card.priority">
                              {{ getPriorityIcon(card.priority) }}
                            </div>
                          }
                          @if (card.assignee) {
                            <div class="card-assignee" [title]="card.assignee">
                              {{ getAssigneeInitials(card.assignee) }}
                            </div>
                          }
                        </div>
                      }
                      <!-- Card Content -->
                      <div class="card-content">
                        <h4 class="card-title">{{ card.title }}</h4>
                        @if (card.description) {
                          <p class="card-description">{{ card.description }}</p>
                        }
                      </div>
                      <!-- Card Tags -->
                      @if (card.tags?.length) {
                        <div class="card-tags">
                          @for (tag of card.tags; track trackByTag($index, tag)) {
                            <span
                              class="card-tag">
                              {{ tag }}
                            </span>
                          }
                        </div>
                      }
                      <!-- Card Footer -->
                      @if (card.dueDate) {
                        <div class="card-footer">
                          <div class="due-date" [class.overdue]="isOverdue(card.dueDate)">
                            📅 {{ formatDueDate(card.dueDate) }}
                          </div>
                        </div>
                      }
                      <!-- Card Actions -->
                      @if (!readonly()) {
                        <div class="card-actions">
                          <button
                            class="edit-card-btn"
                            (click)="editCard(card, $event)"
                            [attr.aria-label]="'Edit ' + card.title">
                            ✏️
                          </button>
                          <button
                            class="delete-card-btn"
                            (click)="deleteCard(card, $event)"
                            [attr.aria-label]="'Delete ' + card.title">
                            🗑️
                          </button>
                        </div>
                      }
                    </div>
                  }
                </div>
                <!-- Empty State -->
                @if (getColumnCards(column.id).length === 0) {
                  <div class="empty-column">
                    <div class="empty-icon">📋</div>
                    <span class="empty-text">No cards</span>
                  </div>
                }
              </div>
            }
          </div>
        }
      </div>
    
      <!-- Loading State -->
      @if (loading()) {
        <div class="loading-overlay">
          <div class="loading-spinner"></div>
          <span>Loading board...</span>
        </div>
      }
    </div>
    `,
  styleUrls: ['./vms-kanban-board.component.scss']
})
export class VmsKanbanBoardComponent implements OnInit, OnDestroy {
  readonly columns = input<KanbanColumn[]>([]);
  readonly cards = input<KanbanCard[]>([]);
  readonly dragAndDrop = input<boolean>(true);
  readonly readonly = input<boolean>(false);
  readonly title = input<string>('Kanban Board');
  readonly subtitle = input<string>('');
  readonly showHeader = input<boolean>(true);
  readonly showActions = input<boolean>(true);
  readonly allowAddColumn = input<boolean>(true);
  readonly allowAddCard = input<boolean>(true);
  readonly loading = input<boolean>(false);
  readonly columnWidth = input<string>('300px');
  readonly maxColumns = input<number>(10);

  readonly cardMove = output<KanbanDragEvent>();
  readonly cardClick = output<KanbanCard>();
  readonly cardAdd = output<{ columnId: string | number; title: string }>();
  readonly cardEdit = output<KanbanCard>();
  readonly cardDelete = output<KanbanCard>();
  readonly columnAdd = output<{ title: string }>();
  readonly columnEdit = output<KanbanColumn>();
  readonly columnDelete = output<KanbanColumn>();
  readonly boardSettings = output<void>();

  // Component state
  showAddColumnForm: boolean = false;
  newColumnTitle: string = '';
  activeAddCardColumn: string | number | null = null;
  newCardTitle: string = '';
  activeColumnMenu: string | number | null = null;
  draggedCard: KanbanCard | null = null;

  ngOnInit(): void {
    this.setupKeyboardListeners();
  }

  ngOnDestroy(): void {
    this.cleanup();
  }

  private setupKeyboardListeners(): void {
    document.addEventListener('click', this.handleDocumentClick.bind(this));
    document.addEventListener('keydown', this.handleGlobalKeydown.bind(this));
  }

  private cleanup(): void {
    document.removeEventListener('click', this.handleDocumentClick.bind(this));
    document.removeEventListener('keydown', this.handleGlobalKeydown.bind(this));
  }

  // Column Management
  addColumn(): void {
    if (!this.newColumnTitle.trim()) return;
    
    this.columnAdd.emit({ title: this.newColumnTitle.trim() });
    this.cancelAddColumn();
  }

  cancelAddColumn(): void {
    this.showAddColumnForm = false;
    this.newColumnTitle = '';
  }

  editColumn(column: KanbanColumn): void {
    this.columnEdit.emit(column);
    this.activeColumnMenu = null;
  }

  deleteColumn(column: KanbanColumn): void {
    if (this.getColumnCards(column.id).length > 0) {
      if (!confirm('This column contains cards. Are you sure you want to delete it?')) {
        return;
      }
    }
    this.columnDelete.emit(column);
    this.activeColumnMenu = null;
  }

  toggleColumn(column: KanbanColumn): void {
    column.collapsed = !column.collapsed;
  }

  toggleColumnMenu(columnId: string | number): void {
    this.activeColumnMenu = this.activeColumnMenu === columnId ? null : columnId;
  }

  // Card Management
  startAddCard(columnId: string | number): void {
    this.activeAddCardColumn = columnId;
    this.newCardTitle = '';
  }

  onCardInputKeydown(columnId: string | number, event: KeyboardEvent): void {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      this.addCard(columnId, event);
    }
  }

  addCard(columnId: string | number, event?: KeyboardEvent): void {
    // If this is triggered by Enter key without Ctrl/Cmd, don't add the card (allow new line)
    if (event && !event.ctrlKey && !event.metaKey) {
      return; // Allow default behavior (new line in textarea)
    }
    
    // Prevent default behavior when actually adding card (Ctrl+Enter or button click)
    if (event) {
      event.preventDefault();
    }
    
    if (!this.newCardTitle.trim()) return;
    
    this.cardAdd.emit({ 
      columnId, 
      title: this.newCardTitle.trim() 
    });
    this.cancelAddCard();
  }

  cancelAddCard(): void {
    this.activeAddCardColumn = null;
    this.newCardTitle = '';
  }

  editCard(card: KanbanCard, event: Event): void {
    event.stopPropagation();
    this.cardEdit.emit(card);
  }

  deleteCard(card: KanbanCard, event: Event): void {
    event.stopPropagation();
    if (confirm('Are you sure you want to delete this card?')) {
      this.cardDelete.emit(card);
    }
  }

  onCardClick(card: KanbanCard): void {
    this.cardClick.emit(card);
  }

  // Drag and Drop
  onDragStart(event: DragEvent, card: KanbanCard): void {
    if (!this.dragAndDrop() || this.readonly()) return;
    
    this.draggedCard = card;
    event.dataTransfer!.effectAllowed = 'move';
    event.dataTransfer!.setData('text/plain', card.id.toString());
    
    // Add visual feedback
    (event.target as HTMLElement).classList.add('dragging');
  }

  onDragEnd(event: DragEvent): void {
    (event.target as HTMLElement).classList.remove('dragging');
    this.draggedCard = null;
  }

  onDragOver(event: DragEvent, column: KanbanColumn): void {
    if (!this.dragAndDrop() || this.readonly() || !this.draggedCard) return;
    
    event.preventDefault();
    event.dataTransfer!.dropEffect = 'move';
  }

  onDrop(event: DragEvent, column: KanbanColumn): void {
    if (!this.dragAndDrop() || this.readonly() || !this.draggedCard) return;
    
    event.preventDefault();
    
    const fromColumn = this.draggedCard.columnId;
    const fromPosition = this.draggedCard.position;
    const toColumn = column.id;
    const columnCards = this.getColumnCards(column.id);
    const toPosition = columnCards.length;

    // Check column limit
    if (column.limit && columnCards.length >= column.limit && fromColumn !== toColumn) {
      alert(`Column "${column.title}" has reached its limit of ${column.limit} cards.`);
      return;
    }

    if (fromColumn !== toColumn || fromPosition !== toPosition) {
      this.cardMove.emit({
        card: this.draggedCard,
        fromColumn,
        toColumn,
        fromPosition,
        toPosition
      });
    }
  }

  // Utility Methods
  getColumnCards(columnId: string | number): KanbanCard[] {
    return this.cards()
      .filter(card => card.columnId === columnId)
      .sort((a, b) => a.position - b.position);
  }

  getGridColumns(): string {
    const visibleColumns = this.columns().filter(col => !col.collapsed).length;
    return `repeat(${Math.min(visibleColumns, this.maxColumns())}, ${this.columnWidth()})`;
  }

  isOverLimit(column: KanbanColumn): boolean {
    if (!column.limit) return false;
    return this.getColumnCards(column.id).length > column.limit;
  }

  getCardClasses(card: KanbanCard): string {
    const classes = [];
    if (card.priority) classes.push(`priority-${card.priority}`);
    if (this.isOverdue(card.dueDate)) classes.push('overdue');
    return classes.join(' ');
  }

  getCardAriaLabel(card: KanbanCard): string {
    let label = card.title;
    if (card.priority) label += `, Priority: ${card.priority}`;
    if (card.assignee) label += `, Assigned to: ${card.assignee}`;
    if (card.dueDate) label += `, Due: ${this.formatDueDate(card.dueDate)}`;
    return label;
  }

  getPriorityIcon(priority: string): string {
    switch (priority) {
      case 'urgent': return '🔴';
      case 'high': return '🟠';
      case 'medium': return '🟡';
      case 'low': return '🟢';
      default: return '⚪';
    }
  }

  getAssigneeInitials(assignee: string): string {
    return assignee
      .split(' ')
      .map(name => name.charAt(0).toUpperCase())
      .slice(0, 2)
      .join('');
  }

  isOverdue(dueDate: Date | string | undefined): boolean {
    if (!dueDate) return false;
    const date = dueDate instanceof Date ? dueDate : new Date(dueDate);
    return date < new Date();
  }

  formatDueDate(dueDate: Date | string): string {
    const date = dueDate instanceof Date ? dueDate : new Date(dueDate);
    const now = new Date();
    const diffTime = date.getTime() - now.getTime();
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

    if (diffDays === 0) return 'Today';
    if (diffDays === 1) return 'Tomorrow';
    if (diffDays === -1) return 'Yesterday';
    if (diffDays > 0) return `${diffDays} days`;
    return `${Math.abs(diffDays)} days ago`;
  }

  // Event Handlers
  onBoardSettings(): void {
    this.boardSettings.emit();
  }

  private handleDocumentClick(event: Event): void {
    const target = event.target as HTMLElement;
    if (!target.closest('.column-menu')) {
      this.activeColumnMenu = null;
    }
  }

  private handleGlobalKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      this.activeColumnMenu = null;
      this.cancelAddColumn();
      this.cancelAddCard();
    }
  }

  // Track By Functions
  trackByColumn(index: number, column: KanbanColumn): string | number {
    return column.id;
  }

  trackByCard(index: number, card: KanbanCard): string | number {
    return card.id;
  }

  trackByTag(index: number, tag: string): string {
    return tag;
  }
}
