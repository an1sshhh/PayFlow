/** The timezone the scheduler uses when a schedule names none (server/reports-server/scheduler/report-scheduler.js). */
export const DEFAULT_SCHEDULE_TIMEZONE = 'Asia/Kolkata';

/** A fixed minute and hour, every day of every month: the only cron that is simply "daily at a time". */
const EVERY_DAY = /^(\d{1,2})\s+(\d{1,2})\s+\*\s+\*\s+\*$/;

/**
 * The daily part of a schedule, "Daily 07:00". The scheduler runs `cron` as the daily job, so a cron that
 * also names days, months, steps or several times is not that simple: it is shown as it is, "Daily (0 7 * * 1)".
 */
export function dailyText(cron: string): string {
  const [, minute, hour] = EVERY_DAY.exec(cron.trim()) ?? [];
  if (minute === undefined || Number(minute) > 59 || Number(hour) > 23) return `Daily (${cron})`;
  return `Daily ${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`;
}

/** Times are in the schedule's own timezone, so one that differs from the usual is named. */
export function timezoneNote(timezone?: string): string {
  return timezone && timezone !== DEFAULT_SCHEDULE_TIMEZONE ? `${timezone} time` : '';
}

/** Recipients on two lines: the first address, then the others. More than one other are counted first, and the tooltip has them all. */
export function recipientLines(emails: string[] = []): { first: string; rest: string } {
  const [first = '', ...others] = emails;
  return { first, rest: (others.length > 1 ? `+${others.length} more: ` : '') + others.join(', ') };
}
