import { describe, it, expect } from 'vitest';
const c = require('../controllers/txn_user_agent_logs.controller');

describe('txn user-agent logs query builder', () => {
    it('maps text filters to escaped, case-insensitive regex on nested paths', () => {
        const q = c._buildQuery({ filters: { ip_address: '10.0.0.1', client_name: 'a(b' } });
        expect(q['user_agent_details.ip_address']).toEqual({ $regex: '10\\.0\\.0\\.1', $options: 'i' });
        expect(q['user_agent_details.client.name']).toEqual({ $regex: 'a\\(b', $options: 'i' });
    });

    it('uses exact match for dropdown filters and ignores non-strings (no operator injection)', () => {
        const q = c._buildQuery({ filters: { type: 'refund', mid: { $ne: '' }, device_type: [{ $ne: 1 }] } });
        expect(q).toEqual({ type: 'refund' });
    });

    it('turns multi-select arrays into $in and drops non-string entries', () => {
        const q = c._buildQuery({ filters: { type: ['intent', 'refund', { $gt: '' }], mid: ['m1'] } });
        expect(q.type).toEqual({ $in: ['intent', 'refund'] });
        expect(q.mid).toBe('m1');
    });

    it('builds an inclusive date range from DD/MM/YYYY or YYYY-MM-DD', () => {
        const q = c._buildQuery({ filters: { from_date: '01/11/2026', to_date: '2026-11-03' } });
        expect(q.created_at.$gte).toEqual(new Date(2026, 10, 1));
        expect(q.created_at.$lte).toEqual(new Date(2026, 10, 3, 23, 59, 59, 999));
    });

    it('global search ORs across every field except _id', () => {
        const q = c._buildQuery({ search: 'axios' });
        const paths = q.$or.map((o) => Object.keys(o)[0]);
        expect(paths).not.toContain('_id');
        expect(paths).toContain('user_agent_details.client.name');
        expect(paths).toContain('trans_id');
    });

    it('sorts by whitelisted columns only, newest first by default', () => {
        expect(c._buildSort({})).toEqual({ created_at: -1 });
        expect(c._buildSort({ sortby: 'ip_address', sortdirection: 1 })).toEqual({ 'user_agent_details.ip_address': 1, _id: 1 });
        expect(c._buildSort({ sortby: '$where' })).toEqual({ created_at: -1 });
    });

    it('delete-matching refuses without a valid as_of snapshot time', () => {
        expect(c._buildDeleteMatchingQuery({ filters: { type: 'refund' } })).toBeNull();
        expect(c._buildDeleteMatchingQuery({ as_of: 'nope' })).toBeNull();
        expect(c._buildDeleteMatchingQuery({ as_of: { $gt: '' } })).toBeNull();
    });

    it('delete-matching keeps the filters and caps created_at at as_of', () => {
        const asOf = '2026-11-25T10:00:00.000Z';
        const q = c._buildDeleteMatchingQuery({ as_of: asOf, filters: { type: ['intent'], from_date: '2026-11-01' } });
        expect(q.type).toBe('intent');
        expect(q.created_at.$gte).toEqual(new Date(2026, 10, 1));
        expect(q.created_at.$lte).toEqual(new Date(asOf));
    });

    it('delete-matching keeps an earlier to_date over as_of', () => {
        const q = c._buildDeleteMatchingQuery({ as_of: '2026-11-25T10:00:00.000Z', filters: { to_date: '2026-11-03' } });
        expect(q.created_at.$lte).toEqual(new Date(2026, 10, 3, 23, 59, 59, 999));
    });
});
