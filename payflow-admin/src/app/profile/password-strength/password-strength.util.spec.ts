import { PASSWORD_PATTERN } from '../../shared/models/auth.model';
import { isStrongPassword, scorePassword } from './password-strength.util';

describe('scorePassword', () => {
  it('is empty for no password', () => {
    expect(scorePassword('')).toEqual({ level: 0, label: '' });
    expect(scorePassword(null)).toEqual({ level: 0, label: '' });
  });

  it('is Poor under 8 characters, whatever the variety', () => {
    expect(scorePassword('Ab1!').label).toBe('Poor');
    expect(scorePassword('Ab1!xyz').level).toBe(1);
  });

  it('adds one level per character class once long enough', () => {
    expect(scorePassword('abcdefgh').label).toBe('Poor');
    expect(scorePassword('abcdEFGH').label).toBe('Not good');
    expect(scorePassword('abcdEF12').label).toBe('Average');
    expect(scorePassword('abcEF12!').label).toBe('Good');
  });

  it('treats any non-alphanumeric character as a symbol', () => {
    expect(scorePassword('Abcdef1 ').level).toBe(4);
    expect(scorePassword('Abcdef1€').level).toBe(4);
  });

  it('calls a password strong exactly when it meets the API rule', () => {
    for (const candidate of ['abcEF12!', 'Passw0rd#', 'abcdefgh', 'ABCDEF12', 'Ab1!', 'Abcdefg1']) {
      expect(isStrongPassword(candidate)).toBe(PASSWORD_PATTERN.test(candidate));
    }
  });
});
