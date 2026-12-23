import { Component, computed, input } from '@angular/core';

import { PfInputComponent, PfSelectComponent, PfTextAreaComponent } from '../../../../shared/components';
import { RegistrationDetail } from '../../reg-newreq.models';
import {
  EMPLOYEE_OPTIONS,
  MONTHLY_TRANSACTION_OPTIONS,
  PAYMENT_GATEWAY_OPTIONS,
  STARTUP_OPTIONS,
  displayName,
  optionsWith,
  placeFlag,
  placeName,
} from '../../reg-newreq.service';

/** Profile tab: read-only business profile of the registration. */
@Component({
  selector: 'app-profile',
  standalone: true,
  imports: [PfInputComponent, PfSelectComponent, PfTextAreaComponent],
  templateUrl: './profile.component.html',
  styleUrls: ['./profile.component.scss'],
})
export class ProfileComponent {
  readonly registrationData = input<RegistrationDetail | null>(null);

  protected readonly name = computed(() => displayName(this.registrationData()));
  protected readonly email = computed(() => {
    const data = this.registrationData();
    return data?.email_id || data?.email || '';
  });
  protected readonly phone = computed(() => {
    const data = this.registrationData();
    return data?.phone_number || data?.phone || '';
  });
  protected readonly businessType = computed(() => (this.registrationData()?.business_type ?? '').toUpperCase());
  protected readonly country = computed(() => placeName(this.registrationData()?.country));
  protected readonly countryFlag = computed(() => placeFlag(this.registrationData()?.country));
  protected readonly state = computed(() => placeName(this.registrationData()?.state));
  protected readonly city = computed(() => placeName(this.registrationData()?.city));

  protected readonly monthlyOptions = computed(() =>
    optionsWith(MONTHLY_TRANSACTION_OPTIONS, this.registrationData()?.monthly_transactions),
  );
  protected readonly employeeOptions = computed(() =>
    optionsWith(EMPLOYEE_OPTIONS, this.registrationData()?.employees),
  );
  protected readonly gatewayOptions = computed(() =>
    optionsWith(PAYMENT_GATEWAY_OPTIONS, this.registrationData()?.current_gatewaye),
  );
  protected readonly startupOptions = computed(() =>
    optionsWith(STARTUP_OPTIONS, this.registrationData()?.isstartup),
  );
}
