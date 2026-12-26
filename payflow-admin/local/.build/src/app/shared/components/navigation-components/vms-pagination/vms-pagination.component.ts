
import { Component, Input, OnInit, OnChanges, SimpleChanges, input, output } from '@angular/core';

@Component({
  selector: 'vms-pagination',
  standalone: true,
  imports: [],
  templateUrl: './vms-pagination.component.html',
  styleUrls: ['./vms-pagination.component.scss']
})
export class VmsPaginationComponent implements OnInit, OnChanges {
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (currentPage/pageSize are owned locally after init: goToPage() and
  //  onPageSizeChange() mutate them directly, so they can't be read-only signals.)
  @Input() pageSize: number = 10; // NOSONAR
  readonly total_records = input<number>(0); // NOSONAR
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (currentPage/pageSize are owned locally after init: goToPage() and
  //  onPageSizeChange() mutate them directly, so they can't be read-only signals.)
  @Input() currentPage: number = 1; // NOSONAR

  readonly onPageClick = output<{
    page: number;
    pageSize: number;
}>(); // NOSONAR

  totalPages: number = 0; // NOSONAR
  pages: number[] = []; // NOSONAR
  showFirstLast: boolean = false; // NOSONAR
  showPrevNext: boolean = false; // NOSONAR

  // Track the select's open/close state for arrow rotation
  isEntriesOpen: boolean = false; // NOSONAR

  ngOnInit() {
    this.calculatePagination();
  }

  ngOnChanges(changes: SimpleChanges) {
    if (changes['pageSize'] || changes['total_records'] || changes['currentPage']) {
      this.calculatePagination();
    }
  }

  private calculatePagination() {
    this.totalPages = Math.ceil(this.total_records() / this.pageSize);
    this.showFirstLast = this.totalPages > 5;
    this.showPrevNext = this.totalPages > 1;
    this.generatePageNumbers();
  }

  private generatePageNumbers() {
    this.pages = [];
    const maxVisiblePages = 5;

    if (this.totalPages <= maxVisiblePages) {
      this.addAllPages();
    } else {
      this.addEllipsisPages();
    }
  }

  private addAllPages() {
    for (let i = 1; i <= this.totalPages; i++) {
      this.pages.push(i);
    }
  }

  private addEllipsisPages() {
    // Removed unused maxVisiblePages constant
    const startPage = Math.max(1, this.currentPage - 2);
    const endPage = Math.min(this.totalPages, this.currentPage + 2);

    this.addStartPages(startPage);
    this.addPageRange(startPage, endPage);
    this.addEndPages(endPage);
  }

  private addStartPages(startPage: number) {
    if (startPage > 1) { // NOSONAR
      this.pages.push(1);
      if (startPage > 2) { // NOSONAR
        this.pages.push(-1); // -1 represents ellipsis // NOSONAR
      }
    }
  }

  private addPageRange(startPage: number, endPage: number) {
    for (let i = startPage; i <= endPage; i++) {
      this.pages.push(i);
    }
  }

  private addEndPages(endPage: number) {
    if (endPage < this.totalPages) { // NOSONAR
      if (endPage < this.totalPages - 1) { // NOSONAR
        this.pages.push(-1); // -1 represents ellipsis // NOSONAR
      }
      this.pages.push(this.totalPages);
    }
  }

  goToPage(page: number) {
    if (page >= 1 && page <= this.totalPages && page !== this.currentPage) {
      this.currentPage = page;
      this.generatePageNumbers();
      this.onPageClick.emit({
        page: this.currentPage,
        pageSize: this.pageSize
      });
    }
  }

  goToFirstPage() {
    this.goToPage(1);
  }

  goToLastPage() {
    this.goToPage(this.totalPages);
  }

  goToPreviousPage() {
    this.goToPage(this.currentPage - 1);
  }

  goToNextPage() {
    this.goToPage(this.currentPage + 1);
  }

  isEllipsis(page: number): boolean {
    return page === -1; // NOSONAR
  }

  onPageSizeChange(event: Event) {
    const target = event.target as HTMLSelectElement;
    const newPageSize = parseInt(target.value, 10); // NOSONAR

    if (newPageSize !== this.pageSize) {
      this.pageSize = newPageSize;
      this.currentPage = 1; // Reset to first page when page size changes // NOSONAR
      this.calculatePagination();
      this.onPageClick.emit({
        page: this.currentPage,
        pageSize: this.pageSize
      });
    }
  }

  getNumberOfRecord() {
    return Math.min(this.currentPage * this.pageSize, this.total_records())
  }
}