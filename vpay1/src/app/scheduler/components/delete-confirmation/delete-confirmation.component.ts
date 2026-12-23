import { Component, computed, input, output } from '@angular/core';

import { PfConfirmationDialogComponent } from '../../../shared/components';

/** "Delete Job" confirmation: permanent delete of a scheduled job. */
@Component({
  selector: 'app-delete-confirmation',
  standalone: true,
  imports: [PfConfirmationDialogComponent],
  templateUrl: './delete-confirmation.component.html',
  styleUrls: ['./delete-confirmation.component.scss'],
})
export class DeleteConfirmationComponent {
  readonly isOpen = input<boolean>(false);
  readonly jobName = input<string>('');
  readonly isDeleting = input<boolean>(false);

  readonly confirm = output<void>();
  readonly cancel = output<void>();

  protected readonly message = computed(
    () =>
      `Are you sure? You are about to permanently delete the job "${this.jobName()}". This action cannot be undone.`,
  );
}
