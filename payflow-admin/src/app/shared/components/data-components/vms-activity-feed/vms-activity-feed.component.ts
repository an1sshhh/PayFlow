import { Component, input, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';

export interface ActivityItem {
  id: string;
  user: {
    name: string;
    avatar?: string;
  };
  action: string;
  target?: string;
  timestamp: Date;
  type: 'info' | 'success' | 'warning' | 'error';
  metadata?: any;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-activity-feed',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './vms-activity-feed.component.html',
  styleUrls: ['./vms-activity-feed.component.scss']
})
export class VmsActivityFeedComponent {
  readonly activities = input<ActivityItem[]>([]);
  readonly maxItems = input<number>(10);
  readonly showTimestamp = input<boolean>(true);
  readonly showAvatars = input<boolean>(true);
  readonly compact = input<boolean>(false);

  getTypeClass(type: string): string {
    return `activity-item--${type}`;
  }

  getRelativeTime(timestamp: Date): string {
    const now = new Date();
    const diff = now.getTime() - timestamp.getTime();
    const minutes = Math.floor(diff / 60000);
    const hours = Math.floor(diff / 3600000);
    const days = Math.floor(diff / 86400000);

    if (minutes < 1) return 'Just now';
    if (minutes < 60) return `${minutes}m ago`;
    if (hours < 24) return `${hours}h ago`;
    if (days < 7) return `${days}d ago`;
    return timestamp.toLocaleDateString();
  }

  getUserInitials(name: string): string {
    return name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2);
  }

  get displayedActivities(): ActivityItem[] {
    return this.activities().slice(0, this.maxItems());
  }

  trackByActivity(index: number, activity: ActivityItem): string {
    return activity.id;
  }
}
