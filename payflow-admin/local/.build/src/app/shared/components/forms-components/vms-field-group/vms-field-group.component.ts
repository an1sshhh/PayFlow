import { Component, input, ChangeDetectionStrategy } from '@angular/core';


@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-field-group',
  standalone: true,
  imports: [],
  templateUrl: './vms-field-group.component.html',
  styleUrls: ['./vms-field-group.component.scss']
})
export class VmsFieldGroupComponent {
  readonly label = input<string>();
  readonly errorMessage = input<string>();
  readonly width = input('350px');
  readonly required = input(false);
}