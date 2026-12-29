import { CdkConnectedOverlay, CdkOverlayOrigin, ConnectedPosition } from '@angular/cdk/overlay';
import { ChangeDetectionStrategy, Component, input, signal } from '@angular/core';
import { PfIconComponent } from '../../../../ui';

let nextId = 0;

/**
 * Small info button that explains a metric or section in plain language. Opens on hover, focus
 * and tap. The bubble is an overlay, so it never widens the page or gets clipped, and the text is
 * wired to the button through aria-describedby.
 */
@Component({
  selector: 'app-dashboard-info-tip',
  standalone: true,
  imports: [CdkConnectedOverlay, CdkOverlayOrigin, PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button type="button" class="tip" cdkOverlayOrigin #origin="cdkOverlayOrigin"
      [attr.aria-label]="label()" [attr.aria-describedby]="id"
      (mouseenter)="open.set(true)" (mouseleave)="open.set(false)" (focus)="open.set(true)" (blur)="open.set(false)"
      (click)="open.set(true)" (keydown.escape)="open.set(false)">
      <pf-icon name="info" [size]="16" />
    </button>
    <span class="text" [id]="id">{{ text() }}</span>
    <ng-template cdkConnectedOverlay [cdkConnectedOverlayOrigin]="origin" [cdkConnectedOverlayOpen]="open()"
      [cdkConnectedOverlayPositions]="positions" [cdkConnectedOverlayPush]="true" [cdkConnectedOverlayViewportMargin]="12">
      <div class="bubble" aria-hidden="true">{{ text() }}</div>
    </ng-template>
  `,
  styleUrl: './dashboard-info-tip.component.scss',
})
export class DashboardInfoTipComponent {
  readonly text = input.required<string>();
  readonly label = input<string>('What does this mean?');

  protected readonly id = `dash-tip-${nextId++}`;
  protected readonly open = signal(false);
  protected readonly positions: ConnectedPosition[] = [
    { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: 6, offsetX: -8 },
    { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'bottom', offsetY: -6, offsetX: -8 },
  ];
}
