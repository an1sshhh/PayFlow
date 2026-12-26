import { Component, Input, input, output } from '@angular/core';


@Component({
  selector: 'vms-tabs',
  standalone: true,
  imports: [],
  templateUrl: './vms-tabs.component.html',
  styleUrls: ['./vms-tabs.component.scss']
})
export class VmsTabsComponent {
  readonly tabs = input<{
    label: string;
    disabled?: boolean;
    isLabel?: boolean;
}[]>([]);
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (two-way [(activeIndex)] binding: selectTab() sets this directly and emits activeIndexChange.)
  @Input() activeIndex: number = 0;
  readonly tabChange = output<number>();
  readonly activeIndexChange = output<number>();

  selectTab(index: number) {
    const tabs = this.tabs();
    if (!tabs[index]?.disabled && !tabs[index]?.isLabel) {
      this.activeIndex = index;
      this.activeIndexChange.emit(index);
      this.tabChange.emit(index);
    }
  }
}
