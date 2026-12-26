import { Component, input, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';

const ICON_MAP: Record<string, string> = {
  save_and_exit: 'savenexit.svg'
};

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-icon',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './vms-icon.component.html',
  styleUrls: ['./vms-icon.component.scss']
})
export class VmsIconComponent {
  readonly name = input<string>('');
  readonly size = input<string>('24px');
  readonly color = input<string>('');
  readonly clickable = input<boolean>(false);

  get iconUrl(): string {
    const fileName = ICON_MAP[this.name()] || this.name();
    return `assets/vms_images/${fileName}`;
  }
}
