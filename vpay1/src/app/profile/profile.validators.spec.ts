import { FormControl, FormGroup } from '@angular/forms';

import { matchesField, notBlank } from './profile.validators';

describe('profile validators', () => {
  it('matchesField flags a Confirm password that differs from the new password', () => {
    const group = new FormGroup({
      newPassword: new FormControl('Secret#12'),
      confirmPassword: new FormControl('', [matchesField('newPassword')]),
    });
    const confirm = group.controls.confirmPassword;
    expect(confirm.valid).toBe(true);

    confirm.setValue('Secret#13');
    expect(confirm.hasError('mismatch')).toBe(true);

    confirm.setValue('Secret#12');
    expect(confirm.valid).toBe(true);
  });

  it('notBlank refuses a value made of spaces only', () => {
    expect(notBlank(new FormControl('   '))).toEqual({ required: true });
    expect(notBlank(new FormControl(' Priya '))).toBeNull();
    expect(notBlank(new FormControl(''))).toBeNull();
  });
});
