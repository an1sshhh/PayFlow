import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { ActivatedRoute } from '@angular/router';

import { PfPageHeaderComponent } from '../shared/components';
import { ProfileComponent } from './profile.component';
import { ProfileTab } from './profile.service';

const PAGE_TABS: readonly ProfileTab[] = ['personal', 'account', 'password'];

/**
 * /profile: the Profile Settings view as a full page (`?tab=account` opens Account Information,
 * `?tab=password` Change Password). The page loads the customer info at once.
 */
@Component({
  selector: 'app-profile-page',
  standalone: true,
  imports: [PfPageHeaderComponent, ProfileComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './profile-page.component.html',
  styleUrls: ['./profile-page.component.scss'],
})
export class ProfilePageComponent {
  private readonly route = inject(ActivatedRoute);

  protected readonly initialTab: ProfileTab = this.tabFromQuery();

  private tabFromQuery(): ProfileTab {
    const tab = this.route.snapshot.queryParamMap.get('tab');
    return PAGE_TABS.find((candidate) => candidate === tab) ?? 'personal';
  }
}
