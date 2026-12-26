/**
 * Server-side idle timeout (PCI DSS 8.2.8)
 *
 * 1. validateAndTouchSession only accepts sessions active within the idle window
 * 2. A session rejected for being idle is revoked with reason IDLE_TIMEOUT
 * 3. refreshActiveSession applies the same rule to /auth/refresh-token
 * 4. The idle window comes from config.sessionIdleTimeoutMinutes (default 15)
 * 5. getLiveSessionOnOtherDevice ignores idle sessions
 */

import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';

let SessionService;
let UserSession;
let config;
let cryptoService;

beforeAll(() => {
  process.env.AES_SECRET = process.env.AES_SECRET || 'unit-test-aes-secret';
  config = require('../config');
  UserSession = require('../models/user_session');
  SessionService = require('../services/sessionService');
  cryptoService = require('../services/crypto');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const minutesAgo = (m) => new Date(Date.now() - m * 60 * 1000);

describe('idle window', () => {
  it('defaults to 15 minutes', () => {
    expect(config.sessionIdleTimeoutMinutes).toBe(15);
  });

  it('idleCutoff is now minus the configured minutes', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-30T12:00:00Z'));
    expect(SessionService.idleCutoff().toISOString()).toBe('2026-10-30T11:45:00.000Z');
  });
});

describe('validateAndTouchSession()', () => {
  it('requires lastActivity inside the idle window and touches it', async () => {
    const find = vi.spyOn(UserSession, 'findOneAndUpdate').mockResolvedValue({ _id: 's1' });
    const revoke = vi.spyOn(UserSession, 'updateOne').mockResolvedValue({ modifiedCount: 0 });

    expect(await SessionService.validateAndTouchSession('tok')).toBe(true);

    const [filter, update] = find.mock.calls[0];
    expect(filter.sessionToken).toBe('tok');
    expect(filter.isActive).toBe(true);
    expect(filter.lastActivity.$gt).toBeInstanceOf(Date);
    expect(update.$set.lastActivity).toBeInstanceOf(Date);
    expect(revoke).not.toHaveBeenCalled();
  });

  it('rejects and revokes an idle session with reason IDLE_TIMEOUT', async () => {
    vi.spyOn(UserSession, 'findOneAndUpdate').mockResolvedValue(null);
    const revoke = vi.spyOn(UserSession, 'updateOne').mockResolvedValue({ modifiedCount: 1 });

    expect(await SessionService.validateAndTouchSession('tok')).toBe(false);

    const [filter, update] = revoke.mock.calls[0];
    expect(filter).toMatchObject({ sessionToken: 'tok', isActive: true });
    expect(filter.lastActivity.$lte).toBeInstanceOf(Date);
    expect(update.$set).toMatchObject({ isActive: false, revokeReason: 'IDLE_TIMEOUT' });
  });

  it('returns false (never throws) when the DB call fails', async () => {
    vi.spyOn(UserSession, 'findOneAndUpdate').mockRejectedValue(new Error('db down'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await SessionService.validateAndTouchSession('tok')).toBe(false);
  });
});

describe('refreshActiveSession()', () => {
  it('swaps in the new access token only for an active, non-idle session', async () => {
    const find = vi.spyOn(UserSession, 'findOneAndUpdate').mockResolvedValue({ _id: 's1' });

    expect(await SessionService.refreshActiveSession('ref', 'newTok')).toBe(true);

    const [filter, update] = find.mock.calls[0];
    expect(filter).toMatchObject({ refreshToken: 'ref', isActive: true });
    expect(filter.lastActivity.$gt).toBeInstanceOf(Date);
    expect(update.$set.sessionToken).toBe('newTok');
  });

  it('refuses an idle or logged-out session and revokes it if idle', async () => {
    vi.spyOn(UserSession, 'findOneAndUpdate').mockResolvedValue(null);
    const revoke = vi.spyOn(UserSession, 'updateOne').mockResolvedValue({ modifiedCount: 1 });

    expect(await SessionService.refreshActiveSession('ref', 'newTok')).toBe(false);
    expect(revoke.mock.calls[0][0]).toMatchObject({ refreshToken: 'ref', isActive: true });
    expect(revoke.mock.calls[0][1].$set.revokeReason).toBe('IDLE_TIMEOUT');
  });
});

describe('getLiveSessionOnOtherDevice()', () => {
  it('skips sessions idle past the window', async () => {
    // A refresh token whose JWT exp is far in the future.
    const jwt = require('jsonwebtoken');
    const liveRefresh = cryptoService.encrypt(jwt.sign({ id: 'u1' }, 'k', { expiresIn: '1h' }));
    const idle = { _id: 'idle', refreshToken: liveRefresh, lastActivity: minutesAgo(20) };
    const recent = { _id: 'recent', refreshToken: liveRefresh, lastActivity: minutesAgo(2) };

    vi.spyOn(UserSession, 'find').mockReturnValue({ sort: () => Promise.resolve([idle, recent]) });
    vi.spyOn(UserSession, 'updateMany').mockResolvedValue({});

    const live = await SessionService.getLiveSessionOnOtherDevice('u1', 'device-a');
    expect(live?._id).toBe('recent');
  });

  it('returns null when the only other session is idle', async () => {
    const jwt = require('jsonwebtoken');
    const liveRefresh = cryptoService.encrypt(jwt.sign({ id: 'u1' }, 'k', { expiresIn: '1h' }));

    vi.spyOn(UserSession, 'find').mockReturnValue({
      sort: () => Promise.resolve([{ _id: 'idle', refreshToken: liveRefresh, lastActivity: minutesAgo(30) }]),
    });
    vi.spyOn(UserSession, 'updateMany').mockResolvedValue({});

    expect(await SessionService.getLiveSessionOnOtherDevice('u1', 'device-a')).toBeNull();
  });
});
