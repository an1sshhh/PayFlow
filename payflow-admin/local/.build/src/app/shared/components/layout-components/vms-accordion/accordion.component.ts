import { Component, OnInit, OnChanges, SimpleChanges, Input, input, output } from '@angular/core';

@Component({
  selector: 'vms-accordion',
  templateUrl: './accordion.component.html',
  styleUrls: ['./accordion.component.css'],
  standalone: true
})
export class AccordionComponent implements OnInit, OnChanges {
  
  readonly manualToggle = input(false);
  readonly isOpen = input(false);
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (two-way [(expanded)] binding: toggle() sets this directly and emits expandedChange.)
  @Input() expanded = false;
  readonly expandedChange = output<boolean>();
  
  active = false;
  
  ngOnInit() {
    this.active = this.expanded || this.isOpen();
  }

  ngOnChanges(changes: SimpleChanges) {
    if (changes['expanded']) {
      this.active = this.expanded;
    }
    if (changes['isOpen']) {
      this.active = this.isOpen();
    }
  }

  toggle() {
    if (!this.manualToggle()) {
      this.active = !this.active;
      this.expanded = this.active;
      this.expandedChange.emit(this.expanded);
    }
  }
}