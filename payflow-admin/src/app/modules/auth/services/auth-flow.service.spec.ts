import { ApiError } from '../../../shared/services/api.service';
import {
  activeSessionFromError,
  formatCountdown,
  maskEmail,
  otpRequiredDetails,
  remainingAttemptsNote,
  sessionDeviceLabel,
  sessionIpLabel,
} from './auth-flow.service';

const apiError = (code: string, details: Record<string, unknown> | null): ApiError =>
  new ApiError('x', 401, code, 'UNAUTHORIZED', details, null);

describe('auth-flow helpers', () => {
  it('masks the local part of an email', () => {
    expect(maskEmail('operations@example.com')).toBe('op*******s@example.com');
    expect(maskEmail('ab@example.com')).toBe('a*@example.com');
    expect(maskEmail('')).toBe('');
  });

  it('formats the code countdown', () => {
    expect(formatCountdown(299)).toBe('4:59');
    expect(formatCountdown(0)).toBe('0:00');
  });

  it('reads the OTP step from an OTP_REQUIRED error only', () => {
    expect(otpRequiredDetails(apiError('OTP_REQUIRED', { otpExpiryMinutes: 3 }))).toEqual({
      otpExpiryMinutes: 3,
      otpDelayed: false,
    });
    expect(otpRequiredDetails(apiError('INVALID_CREDENTIALS', null))).toBeNull();
  });

  it('adds the remaining attempts when the API reports them', () => {
    expect(remainingAttemptsNote(apiError('INVALID_CREDENTIALS', { remainingAttempts: 1 }))).toBe(
      'You have 1 attempt remaining before account lock.',
    );
    expect(remainingAttemptsNote(apiError('INVALID_CREDENTIALS', null))).toBe('');
  });

  it('describes the other active session', () => {
    const session = activeSessionFromError(
      apiError('SESSION_ALREADY_ACTIVE', {
        activeSession: { os: 'Windows', device: 'Desktop', ipAddress: '::ffff:10.0.0.1' },
      }),
    );
    expect(session).not.toBeNull();
    expect(sessionDeviceLabel(session!)).toBe('Windows PC');
    expect(sessionIpLabel(session!)).toBe('10.0.0.1');
  });
});
