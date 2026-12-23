import { ApiError } from '../../../shared/services/api.service';
import { loginErrorMessage } from './login.messages';

function apiError(status: number, code: string, message = 'API message'): ApiError {
  return new ApiError(message, status, code, 'ERROR', null, null);
}

describe('loginErrorMessage', () => {
  it('maps wrong credentials to one generic message', () => {
    expect(loginErrorMessage(apiError(401, 'INVALID_CREDENTIALS'))).toBe(
      'Invalid email or password.',
    );
  });

  it('maps the rate limit', () => {
    expect(loginErrorMessage(apiError(429, 'RATE_LIMITED'))).toBe(
      'Too many attempts. Please wait a few minutes and try again.',
    );
  });

  it('shows the API message for a disabled user or a suspended merchant', () => {
    expect(loginErrorMessage(apiError(403, 'USER_DISABLED', 'This user is disabled'))).toBe(
      'This user is disabled',
    );
    expect(
      loginErrorMessage(apiError(403, 'MERCHANT_SUSPENDED', 'The merchant is suspended')),
    ).toBe('The merchant is suspended');
  });

  it('falls back to a generic message for anything else', () => {
    expect(loginErrorMessage(apiError(500, 'INTERNAL_ERROR'))).toBe(
      'Login failed. Please try again.',
    );
    expect(loginErrorMessage(apiError(0, 'NETWORK_ERROR'))).toBe('Login failed. Please try again.');
    expect(loginErrorMessage(apiError(403, 'FORBIDDEN'))).toBe('Login failed. Please try again.');
  });
});
