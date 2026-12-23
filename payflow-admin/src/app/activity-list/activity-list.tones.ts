import { BadgeTone } from '../shared/components';
import { ActivityCategory, ActivityStatus } from './activity-list.service';

/** Badge tones of the Activity Type and Status columns (never red: failures are navy or amber). */
const CATEGORY_TONES: Record<ActivityCategory, BadgeTone> = {
  Create: 'success',
  Update: 'primary',
  Delete: 'warning',
  Restore: 'success',
  Approve: 'primary',
  Reject: 'warning',
  'Role Assignment': 'info',
  'Password Reset': 'info',
  Login: 'info',
  Logout: 'info',
  Export: 'primary',
  'Failed Login': 'navy',
  Other: 'neutral',
};

export function categoryTone(category: ActivityCategory): BadgeTone {
  return CATEGORY_TONES[category];
}

export function statusTone(status: ActivityStatus): BadgeTone {
  return status === 'Failure' ? 'navy' : 'success';
}
