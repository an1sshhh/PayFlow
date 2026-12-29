import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { PfButtonComponent } from '../../../../ui/layout';
import { DashboardInfoTipComponent } from '../dashboard-info-tip/dashboard-info-tip.component';

/** Title row of a dashboard section: name, explanation, one line of context, its own actions, PDF export. */
@Component({
  selector: 'app-dashboard-section-head',
  standalone: true,
  imports: [PfButtonComponent, DashboardInfoTipComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="text">
      <h2 class="title">
        {{ heading() }}
        @if (help()) {
          <app-dashboard-info-tip [text]="help()" [label]="'About ' + heading()" />
        }
      </h2>
      @if (hint()) {
        <p class="hint">{{ hint() }}</p>
      }
    </div>
    <div class="actions">
      <ng-content />
      @if (exportable()) {
        <pf-button type="secondary" size="small" icon="download" label="Export" tooltip="Download this section as PDF"
          [aria-label]="'Export ' + heading() + ' as PDF'" [disabled]="!canExport()" (onClick)="exportPdf.emit()" />
      }
    </div>
  `,
  styleUrl: './dashboard-section-head.component.scss',
})
export class DashboardSectionHeadComponent {
  readonly heading = input.required<string>();
  readonly help = input<string>('');
  readonly hint = input<string>('');
  readonly exportable = input<boolean>(true);
  readonly canExport = input<boolean>(false);
  readonly exportPdf = output<void>();
}
