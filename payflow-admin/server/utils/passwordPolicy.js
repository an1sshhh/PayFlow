'use strict';

/**
 * Password policy for admin and merchant accounts (VAPT 4.9, CWE-521).
 *
 * Single server-side source of truth: every path that sets a password must call
 * validatePassword(). src/app/shared/utils/password-policy.ts mirrors the
 * pattern rules for instant feedback; zxcvbn (which also covers the ~30k most
 * common leaked passwords) runs only here.
 */

const zxcvbn = require('zxcvbn');

const MIN_LENGTH = 12;
// The login form takes at most 50 characters, so a longer password could be set
// but never typed in again. (bcrypt also ignores everything past 72 bytes.)
const MAX_LENGTH = 50;
const MIN_SCORE = 3;
// Letters that must remain once a predictable word is removed.
const MIN_OTHER_LETTERS = 4;

const DISALLOWED_PATTERNS = ['admin', 'password', 'qwerty', 'letmein', 'welcome', 'monkey', 'abc123', '123456'];

const SEQUENCE_RE = /(123456|234567|345678|456789|567890|abcdef|qwerty|asdfgh|zxcvbn|qazwsx|1qaz|2wsx)/i;

// Fine inside a longer passphrase, but not as the only word ("Vernost@2026").
const PREDICTABLE_WORDS = [
    'vernost', 'vepay', 'clubclass',
    'summer', 'winter', 'spring', 'autumn', 'monsoon',
    'january', 'february', 'march', 'april', 'june', 'july', 'august',
    'september', 'october', 'november', 'december',
    'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
    'mumbai', 'dubai', 'india', 'merchant', 'login', 'secret', 'test', 'user', 'pass',
];

const LEET = { '@': 'a', 4: 'a', 3: 'e', 1: 'i', '!': 'i', 0: 'o', $: 's', 5: 's' };

/** The password in lower case, as typed and with p@ssw0rd-style swaps undone. */
function spellings(password) {
    const lower = password.toLowerCase();
    return [lower, lower.replace(/[@431!0$5]/g, (c) => LEET[c])];
}

/** Words of 4+ characters taken from the account's names and email local parts. */
function personalWords(personal) {
    return (Array.isArray(personal) ? personal : [personal])
        .filter((v) => typeof v === 'string')
        .flatMap((v) => v.split('@')[0].toLowerCase().split(/[^\p{L}\p{N}]+/u))
        .filter((w) => w.length >= 4);
}

function isMostlyPredictable(text) {
    const words = PREDICTABLE_WORDS.filter((w) => text.includes(w));
    if (!words.length) return false;
    const rest = words.reduce((left, w) => left.split(w).join(' '), text);
    return rest.replace(/[^\p{L}]/gu, '').length < MIN_OTHER_LETTERS;
}

/**
 * One word padded with digits or symbols ("Cricket@2026", "Ch4ngeme#2026"),
 * whatever the word is. This is the shape dictionary attacks try first.
 */
function isSinglePaddedWord(password) {
    const unswapped = password.replace(/(?<=\p{L})[@4310$5](?=\p{L})/gu, (c) => LEET[c]);
    return [password, unswapped].some((p) => /^[^\p{L}]*\p{L}\p{Ll}+[^\p{L}]*$/u.test(p));
}

const fail = (message) => ({ valid: false, message });

/**
 * @param {string} password
 * @param {string|string[]} [personal] the account's names and email
 * @returns {{valid: boolean, message?: string}}
 */
function validatePassword(password, personal = []) {
    if (typeof password !== 'string' || password.length < MIN_LENGTH) {
        return fail('Password must be at least 12 characters long.');
    }
    if (password.length > MAX_LENGTH) {
        return fail(`Password must be at most ${MAX_LENGTH} characters long.`);
    }

    const forms = spellings(password);
    if (DISALLOWED_PATTERNS.some((p) => forms.some((f) => f.includes(p)))) {
        return fail('Password contains a disallowed pattern or is too common.');
    }
    if (SEQUENCE_RE.test(password)) {
        return fail('Password contains sequential characters or a keyboard pattern.');
    }

    const own = personalWords(personal);
    if (own.some((w) => forms.some((f) => f.includes(w)))) {
        return fail('Password must not contain your name or email.');
    }
    if (isSinglePaddedWord(password)) {
        return fail('Password is a single word with numbers or symbols. Use two or more unrelated words.');
    }
    if (forms.some(isMostlyPredictable)) {
        return fail('Password is based on a common or easily guessed word. Try a stronger one.');
    }
    if (zxcvbn(password, [...PREDICTABLE_WORDS, ...own]).score < MIN_SCORE) {
        return fail('Password is too weak. Try a stronger one.');
    }
    return { valid: true };
}

module.exports = { validatePassword };
