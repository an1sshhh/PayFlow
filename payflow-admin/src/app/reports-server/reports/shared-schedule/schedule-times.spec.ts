import { dailyText, recipientLines, timezoneNote } from './schedule-times';

describe('schedule times', () => {
  it('says a fixed daily time in words', () => {
    expect(dailyText('0 7 * * *')).toBe('Daily 07:00');
    expect(dailyText(' 30  18 * * * ')).toBe('Daily 18:30');
    expect(dailyText('0 0 * * *')).toBe('Daily 00:00');
  });

  it('keeps any cron that means something else', () => {
    for (const cron of ['0 7 * * 1', '0 7 1 * *', '0 7 * 6 *', '*/5 * * * *', '0 7,19 * * *', '0 7-9 * * *', '0 25 * * *', '60 7 * * *', '0 0 7 * * *']) {
      expect(dailyText(cron)).toBe(`Daily (${cron})`);
    }
  });

  it('puts recipients on two lines and counts the ones left out', () => {
    expect(recipientLines()).toEqual({ first: '', rest: '' });
    expect(recipientLines(['a@b.co'])).toEqual({ first: 'a@b.co', rest: '' });
    expect(recipientLines(['a@b.co', 'c@d.co', 'e@f.co', 'g@h.co'])).toEqual({ first: 'a@b.co', rest: '+3 more: c@d.co, e@f.co, g@h.co' });
  });

  it('names only an unusual timezone', () => {
    expect(timezoneNote('Asia/Kolkata')).toBe('');
    expect(timezoneNote(undefined)).toBe('');
    expect(timezoneNote('Asia/Dubai')).toBe('Asia/Dubai time');
  });
});
