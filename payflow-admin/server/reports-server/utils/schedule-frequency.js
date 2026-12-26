/**
 * Schedule frequency & recipient helpers (pure, stateless).
 *
 * A schedule can run Daily, Weekly and Monthly at the same time; the scheduler starts one cron job per
 * enabled frequency (see report-scheduler#getEnabledFrequencyJobs). These helpers validate what the
 * client sent, normalise it to the stored shape, and compute the next run in the schedule's timezone.
 */
const cronParser = require('cron-parser');
const moment = require('moment-timezone');

const DEFAULT_TIMEZONE = 'Asia/Kolkata';
const DEFAULT_TIME = '08:00';
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_RECIPIENTS = 50;
const WEEK_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** 'HH:mm' → { hour, minute }. Midnight stays 0 (no `|| 8` fallbacks). */
function parseTime(time) {
  const [hour, minute] = String(time).split(':').map(Number);
  return { hour, minute };
}

/** Validates a 5-field cron expression. @returns {string} an error message, or '' when valid */
function cronError(expression) {
  const cron = String(expression || '').trim();
  if (!cron) return 'Daily cron expression is required';
  if (cron.split(/\s+/).length !== 5) return 'Cron expression must have 5 fields (minute hour day month weekday)';
  try {
    cronParser.parseExpression(cron);
    return '';
  } catch (err) {
    return `Invalid cron expression: ${err.message}`;
  }
}

/** The cron of every enabled frequency, in Daily, Weekly, Monthly order. */
function frequencyJobs(frequency) {
  const jobs = [];
  if (frequency?.daily?.enabled) jobs.push({ type: 'daily', cronExpression: frequency.cronExpression });
  if (frequency?.weekly?.enabled) {
    const t = parseTime(frequency.weekly.time);
    jobs.push({ type: 'weekly', cronExpression: `${t.minute} ${t.hour} * * ${WEEK_DAYS.indexOf(frequency.weekly.day)}` });
  }
  if (frequency?.monthly?.enabled) {
    const t = parseTime(frequency.monthly.time);
    jobs.push({ type: 'monthly', cronExpression: `${t.minute} ${t.hour} ${frequency.monthly.date} * *` });
  }
  return jobs;
}

/**
 * Validates and normalises a schedule's frequency.
 * @returns {{ frequency?: object, error?: string }}
 */
function normalizeFrequency(input) {
  if (!input || typeof input !== 'object') return { error: 'Frequency is required' };

  const timezone = input.timezone ? String(input.timezone) : DEFAULT_TIMEZONE;
  if (!moment.tz.zone(timezone)) return { error: `Unknown timezone "${timezone}"` };

  const dailyOn = input.daily?.enabled === true;
  const weeklyOn = input.weekly?.enabled === true;
  const monthlyOn = input.monthly?.enabled === true;
  if (!dailyOn && !weeklyOn && !monthlyOn) return { error: 'Enable at least one frequency (daily, weekly or monthly)' };

  const frequency = {
    timezone,
    daily: { enabled: dailyOn },
    weekly: { enabled: weeklyOn, day: input.weekly?.day || 'Monday', time: input.weekly?.time || DEFAULT_TIME },
    monthly: { enabled: monthlyOn, date: Number(input.monthly?.date) || 1, time: input.monthly?.time || DEFAULT_TIME },
  };

  // Accept any casing of the day name, store it capitalised.
  const day = WEEK_DAYS.find(d => d.toLowerCase() === String(frequency.weekly.day).toLowerCase());
  if (weeklyOn && !day) return { error: 'Weekly day must be a day of the week' };
  frequency.weekly.day = day || 'Monday';

  if (weeklyOn && !TIME_RE.test(frequency.weekly.time)) return { error: 'Weekly time must be in 24 hour HH:mm format' };
  if (monthlyOn && !TIME_RE.test(frequency.monthly.time)) return { error: 'Monthly time must be in 24 hour HH:mm format' };
  if (monthlyOn && (!Number.isInteger(frequency.monthly.date) || frequency.monthly.date < 1 || frequency.monthly.date > 28)) {
    return { error: 'Monthly date must be between 1 and 28' };
  }

  if (dailyOn) {
    const error = cronError(input.cronExpression);
    if (error) return { error };
    frequency.cronExpression = String(input.cronExpression).trim();
  }

  const jobs = frequencyJobs({ ...frequency, cronExpression: frequency.cronExpression });
  // Without Daily, cronExpression mirrors the first enabled job, so older readers of the single
  // cron (getCronExpression, the table) see a real schedule rather than a stale daily one.
  if (!dailyOn) frequency.cronExpression = jobs[0].cronExpression;
  frequency.type = jobs[0].type;

  return { frequency };
}

/** Earliest next run across every enabled frequency, in the schedule's timezone. */
function nextRunAt(frequency, now = new Date()) {
  const tz = frequency?.timezone || DEFAULT_TIMEZONE;
  const times = frequencyJobs(frequency)
    .map(job => {
      try {
        return cronParser.parseExpression(job.cronExpression, { tz, currentDate: now }).next().toDate();
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  if (times.length === 0) return new Date(now.getTime() + 24 * 60 * 60 * 1000);
  return new Date(Math.min(...times.map(t => t.getTime())));
}

/**
 * Validates recipients: trims, lowercases and de-duplicates the addresses.
 * @returns {{ recipients?: object, error?: string }}
 */
function normalizeRecipients(input) {
  const list = input?.emailIds;
  if (!Array.isArray(list) || list.length === 0) return { error: 'At least one recipient email is required' };
  const emailIds = [...new Set(list.map(e => String(e ?? '').trim().toLowerCase()).filter(Boolean))];
  if (emailIds.length === 0) return { error: 'At least one recipient email is required' };
  if (emailIds.length > MAX_RECIPIENTS) return { error: `A schedule can have at most ${MAX_RECIPIENTS} recipients` };
  const invalid = emailIds.find(e => !EMAIL_RE.test(e));
  if (invalid) return { error: `Invalid recipient email: ${invalid}` };
  return { recipients: { ...input, emailIds } };
}

module.exports = {
  DEFAULT_TIMEZONE,
  MAX_RECIPIENTS,
  WEEK_DAYS,
  cronError,
  frequencyJobs,
  normalizeFrequency,
  nextRunAt,
  normalizeRecipients,
};
