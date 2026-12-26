'use strict';

const path = require('path');

/**
 * Resolve a file name from a request inside `baseDir`, or return null.
 * Only a bare file name is accepted: no "/" or "\\", no NUL, no leading dot,
 * no "..". The resolved path must be directly inside baseDir.
 */
const SAFE_FILE_NAME_RE = /^[^/\\\0.][^/\\\0]{0,254}$/;

function resolveInside(baseDir, fileName) {
    if (typeof fileName !== 'string' || !SAFE_FILE_NAME_RE.test(fileName) || fileName.includes('..')) {
        return null;
    }
    const base = path.resolve(baseDir);
    const full = path.resolve(base, fileName);
    if (path.dirname(full) !== base) {
        return null;
    }
    return full;
}

module.exports = { resolveInside, SAFE_FILE_NAME_RE };
