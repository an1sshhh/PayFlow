const moment = require('moment-timezone');

const { buildPeriodWindows, mapPaymentMethodType } = require('./merchantLimit.js');

const TZ = 'Asia/Kolkata';

/** Build the windows as at midday on `isoDate`, in TZ. */
const windowsAt = (isoDate) => buildPeriodWindows(moment.tz(`${isoDate} 12:00`, TZ));

/** Render a boundary Date back into TZ for readable assertions. */
const at = (date) => moment(date).tz(TZ).format('YYYY-MM-DD HH:mm');

describe('buildPeriodWindows — Apr–Mar fiscal year', () => {
	// [date under test, expected quarterly, halfyearly, yearly] as [start, end]
	const cases = [
		['2026-04-01', ['2026-04-01', '2026-07-01'], ['2026-04-01', '2026-10-01'], ['2026-04-01', '2027-04-01']],
		['2026-06-30', ['2026-04-01', '2026-07-01'], ['2026-04-01', '2026-10-01'], ['2026-04-01', '2027-04-01']],
		['2026-07-01', ['2026-07-01', '2026-10-01'], ['2026-04-01', '2026-10-01'], ['2026-04-01', '2027-04-01']],
		['2026-09-30', ['2026-07-01', '2026-10-01'], ['2026-04-01', '2026-10-01'], ['2026-04-01', '2027-04-01']],
		['2026-10-01', ['2026-10-01', '2027-01-01'], ['2026-10-01', '2027-04-01'], ['2026-04-01', '2027-04-01']],
		['2026-12-31', ['2026-10-01', '2027-01-01'], ['2026-10-01', '2027-04-01'], ['2026-04-01', '2027-04-01']],
		// Jan–Mar belongs to the fiscal year that started in the PREVIOUS April.
		['2027-01-01', ['2027-01-01', '2027-04-01'], ['2026-10-01', '2027-04-01'], ['2026-04-01', '2027-04-01']],
		['2027-03-31', ['2027-01-01', '2027-04-01'], ['2026-10-01', '2027-04-01'], ['2026-04-01', '2027-04-01']],
	];

	it.each(cases)('%s → fiscal quarter/half/year windows', (date, quarterly, halfyearly, yearly) => {
		const w = windowsAt(date);
		expect([at(w.quarterly.start), at(w.quarterly.end)]).toEqual(quarterly.map((d) => `${d} 00:00`));
		expect([at(w.halfyearly.start), at(w.halfyearly.end)]).toEqual(halfyearly.map((d) => `${d} 00:00`));
		expect([at(w.yearly.start), at(w.yearly.end)]).toEqual(yearly.map((d) => `${d} 00:00`));
	});

	it('leaves daily/weekly/monthly on the calendar', () => {
		const w = windowsAt('2027-01-06'); // a Wednesday
		expect([at(w.daily.start), at(w.daily.end)]).toEqual(['2027-01-06 00:00', '2027-01-07 00:00']);
		// ISO week → Monday-start
		expect([at(w.weekly.start), at(w.weekly.end)]).toEqual(['2027-01-04 00:00', '2027-01-11 00:00']);
		expect([at(w.monthly.start), at(w.monthly.end)]).toEqual(['2027-01-01 00:00', '2027-02-01 00:00']);
	});

	it('rolls the quarter and half at 1 Oct while staying in the same fiscal year', () => {
		const sep = windowsAt('2026-09-30');
		const oct = windowsAt('2026-10-01');
		// [start, end) windows are contiguous: the new one opens where the old closed.
		expect(oct.quarterly.start).toEqual(sep.quarterly.end);
		expect(oct.halfyearly.start).toEqual(sep.halfyearly.end);
		// ...but the fiscal year is unchanged.
		expect(oct.yearly.start).toEqual(sep.yearly.start);
		expect(oct.yearly.end).toEqual(sep.yearly.end);
	});

	it('opens every window strictly before it closes', () => {
		const w = windowsAt('2026-09-03');
		for (const period of Object.keys(w)) {
			expect(w[period].start.getTime()).toBeLessThan(w[period].end.getTime());
		}
	});

	it('respects the supplied timezone for boundaries', () => {
		const utc = buildPeriodWindows(moment.tz('2026-04-01 12:00', 'UTC'));
		expect(moment(utc.yearly.start).toISOString()).toBe('2026-04-01T00:00:00.000Z');
		const ist = windowsAt('2026-04-01');
		// IST midnight is 18:30 UTC the previous day.
		expect(moment(ist.yearly.start).toISOString()).toBe('2026-03-31T18:30:00.000Z');
	});
});

describe('mapPaymentMethodType', () => {
	it.each([
		[{ type: 'UPI' }, 'upi'],
		[{ type: 'WL' }, 'wallet'],
		[{ type: 'NETBANKING' }, 'bank_transfer'],
		[{ type: 'CARD', card_details: { card_type: 'CC' } }, 'credit_card'],
		[{ type: 'CARD', card_details: { card_type: 'credit_card' } }, 'credit_card'],
		[{ type: 'CARD', card_details: { card_type: 'DC' } }, 'debit_card'],
		[{ type: 'CARD', card_details: { card_type: 'debit' } }, 'debit_card'],
	])('%j → %s', (details, expected) => {
		expect(mapPaymentMethodType(details)).toBe(expected);
	});

	it.each([
		[undefined],
		[{}],
		[{ type: 'EMI' }],
		[{ type: 'CARD' }],
		[{ type: 'CARD', card_details: { card_type: 'VISA' } }],
	])('%j → null (check skipped)', (details) => {
		expect(mapPaymentMethodType(details)).toBeNull();
	});
});
