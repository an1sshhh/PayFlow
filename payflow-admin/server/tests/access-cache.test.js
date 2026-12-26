/**
 * Permission snapshot cache (performance)
 *
 * The DB is remote (~300 ms/round trip). hasMenuAccess must load user + role
 * once per user per TTL, not on every check, and invalidation must force a
 * reload.
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';

let roleAccess;
let Users;
let Role;

beforeAll(() => {
  process.env.AES_SECRET = process.env.AES_SECRET || 'unit-test-aes-secret';
  roleAccess = require('../middleware/roleAccessCheck');
  Users = require('../models/user_management');
  Role = require('../models/role');
});

beforeEach(() => roleAccess.invalidateAccessCache());
afterEach(() => vi.restoreAllMocks());

const lean = (v) => ({ lean: async () => v });

describe('hasMenuAccess cache', () => {
  it('loads user + role once for many checks', async () => {
    const u = vi.spyOn(Users, 'findById').mockReturnValue(lean({ role: 'r1' }));
    const r = vi.spyOn(Role, 'findById').mockReturnValue(lean({
      access: [{ title: 'Masters', access: [], children: [{ title: 'Role Management', access: [{ access: true }] }] },
               { title: 'Transactions', access: [{ access: false }] }],
    }));

    const results = await Promise.all([
      roleAccess.hasMenuAccess('u1', 'Role Management'),
      roleAccess.hasMenuAccess('u1', 'Transactions'),
      roleAccess.hasMenuAccess('u1', 'Settlements'),
      roleAccess.hasMenuAccess('u1', 'Role Management'),
    ]);
    expect(results).toEqual([true, false, false, true]);
    expect(u).toHaveBeenCalledTimes(1);
    expect(r).toHaveBeenCalledTimes(1);
  });

  it('superusers pass without loading the role', async () => {
    vi.spyOn(Users, 'findById').mockReturnValue(lean({ role: 'admin' }));
    const r = vi.spyOn(Role, 'findById');
    expect(await roleAccess.hasMenuAccess('u2', 'Anything')).toBe(true);
    expect(r).not.toHaveBeenCalled();
  });

  it('invalidation forces a reload', async () => {
    const u = vi.spyOn(Users, 'findById').mockReturnValue(lean({ role: 'admin' }));
    await roleAccess.hasMenuAccess('u3', 'X');
    roleAccess.invalidateAccessCache('u3');
    await roleAccess.hasMenuAccess('u3', 'X');
    expect(u).toHaveBeenCalledTimes(2);
  });

  it('does not cache a failed lookup', async () => {
    const u = vi.spyOn(Users, 'findById')
      .mockReturnValueOnce({ lean: async () => { throw new Error('db down'); } })
      .mockReturnValue(lean({ role: 'admin' }));
    await expect(roleAccess.hasMenuAccess('u4', 'X')).rejects.toThrow('db down');
    expect(await roleAccess.hasMenuAccess('u4', 'X')).toBe(true);
    expect(u).toHaveBeenCalledTimes(2);
  });
});
