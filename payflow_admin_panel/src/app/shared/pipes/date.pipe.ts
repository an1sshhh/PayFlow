import { Pipe, PipeTransform } from '@angular/core';

import {
  DEFAULT_DATE_FORMAT,
  DEFAULT_DATE_TIME_FORMAT,
  DateInput,
  PRECISE_DATE_TIME_FORMAT,
  formatDateTime,
  formatRelativeTime,
} from '../utils/date.util';

/**
 * ISO date -> display text in the browser's time zone; empty values render as "-".
 *   {{ payment.createdAt | pfDate }}              31 Jan 2026, 15:00
 *   {{ payment.createdAt | pfDate: 'date' }}      31 Jan 2026
 *   {{ payment.createdAt | pfDate: 'precise' }}   31 Jan 2026, 15:00:00
 *   {{ payment.createdAt | pfDate: 'relative' }}  3 minutes ago
 *   {{ payment.createdAt | pfDate: 'dd/MM/yyyy' }} any Angular date format
 */
@Pipe({ name: 'pfDate', standalone: true })
export class DatePipe implements PipeTransform {
  transform(value: DateInput, format: string = 'datetime', fallback = '-'): string {
    switch (format) {
      case 'relative':
        return formatRelativeTime(value, new Date(), fallback);
      case 'date':
        return formatDateTime(value, DEFAULT_DATE_FORMAT, fallback);
      case 'precise':
        return formatDateTime(value, PRECISE_DATE_TIME_FORMAT, fallback);
      case 'datetime':
        return formatDateTime(value, DEFAULT_DATE_TIME_FORMAT, fallback);
      default:
        return formatDateTime(value, format, fallback);
    }
  }
}
