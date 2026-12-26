const IS_PROD = (process.env.NODE_ENV || '').toUpperCase() === 'PROD';

/**
 * Classify an error into a JobErrorType string.
 * @param {Error|any} err
 * @returns {string}
 */
function classifyError(err) {
  if (!err) return 'UnknownError';
  const msg = (err.message || '').toLowerCase();
  const code = (err.code || err.name || '').toLowerCase();

  if (msg.includes('timeout') || code.includes('timeout')) return 'TimeoutError';
  if (msg.includes('network') || msg.includes('enotfound') || msg.includes('econnrefused') || msg.includes('socket')) return 'NetworkError';
  if (msg.includes('validation') || msg.includes('cast to') || code.includes('validationerror')) return 'ValidationError';
  if (msg.includes('mongo') || msg.includes('mongoose') || code.includes('mongo')) return 'DatabaseError';
  if (msg.includes('auth') || msg.includes('unauthorized') || msg.includes('forbidden') || msg.includes('permission')) return 'AuthError';
  if (msg.includes('external') || msg.includes('api') || msg.includes('axios') || msg.includes('fetch')) return 'ExternalApiError';
  if (msg.includes('business') || msg.includes('invalid data') || msg.includes('not found')) return 'BusinessLogicError';
  return 'UnknownError';
}

/**
 * Convert a raw error into a serialisable IJobError object.
 * Stack trace is stripped in PROD.
 * @param {Error|any} err
 * @returns {object}
 */
function toJobError(err) {
  const type = classifyError(err);
  const result = {
    message: err?.message || String(err),
    type,
    code: err?.code || undefined,
    context: err?.context || undefined
  };
  if (!IS_PROD && err?.stack) {
    result.stack = err.stack;
  }
  return result;
}

module.exports = { classifyError, toJobError };
