import { _IdGenerator } from '@angular/cdk/a11y';
import {
  ChangeDetectionStrategy, Component, TemplateRef, ViewChild, ViewContainerRef, inject, input, output,
} from '@angular/core';
import { PfIconComponent } from '../icon/icon.component';
import { dialogLayer } from '../modal/dialog-layer';

/**
 * A modal panel at the right edge, full screen on phones. The page behind it stays in view.
 *
 *   <pf-side-panel title="Filters" [open]="isOpen" (closed)="isOpen = false">
 *     ...
 *     <pf-button slot="footer" label="Show results" size="medium" />
 *   </pf-side-panel>
 *
 * It never closes itself: `closed` asks the page to set `open` to false.
 */
@Component({
  selector: 'pf-side-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PfIconComponent],
  templateUrl: './side-panel.component.html',
  styleUrl: './side-panel.component.scss',
  // `title` is an input here. Left on the element it would also be a hover tooltip.
  host: { '[attr.title]': 'null' },
})
export class PfSidePanelComponent {
  readonly open = input(false);
  readonly title = input.required<string>();
  readonly wide = input(false);
  readonly closed = output<void>();

  @ViewChild('panel', { static: true }) private readonly template!: TemplateRef<unknown>;
  @ViewChild('panel', { static: true, read: ViewContainerRef }) private readonly container!: ViewContainerRef;

  protected readonly titleId = inject(_IdGenerator).getId('pf-side-panel-title-');

  constructor() {
    dialogLayer({
      open: this.open,
      template: () => this.template,
      container: () => this.container,
      escape: () => this.closed.emit(),
    });
  }
}
