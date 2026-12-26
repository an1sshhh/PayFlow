import { Component, input, output, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-button',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './vms-button.component.html',
  styleUrls: ['./vms-button.component.scss']
})
export class VmsButtonComponent {
  readonly label = input<string>('');
  readonly type = input<'primary' | 'secondary' | 'flat'>('primary');
  readonly borderType = input<'solid' | 'dashed' | 'dotted' | 'none'>('solid');
  readonly borderWidth = input<string>('1px');
  readonly borderColor = input<string>('');
  readonly borderRadius = input<string>('8px');
  readonly disabled = input<boolean>(false);
  readonly loading = input<boolean>(false);
  readonly size = input<'small' | 'medium' | 'large'>('large');
  readonly fullWidth = input<boolean>(false);
  readonly tooltip = input<string>('');
  readonly customStyle = input<{
    [key: string]: any;
}>({});

  readonly onClick = output<Event>(); //NOSONAR

  btnClicked(event: Event) {
   
    if (!this.disabled() && !this.loading()) {
      this.onClick.emit(event);
    }
  }

  getButtonStyles() {
    return {
      'border-style': this.borderType(),
      'border-width': this.borderType() !== 'none' ? this.borderWidth() : '0',
      'border-color': this.borderColor(),
      'border-radius': this.borderRadius(),
      ...this.customStyle()
    };
  }

  getButtonClasses() {
    return {
      'vms-btn': true,
      [this.type() || 'primary']: true,
      [this.size() || 'medium']: true,
      'full-width': this.fullWidth(),
      'loading': this.loading(),
      'disabled': this.disabled()
    };
  }
}
