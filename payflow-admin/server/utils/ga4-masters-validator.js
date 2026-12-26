/**
 * GA4 Masters Validation Utility
 * Pure validation functions for ga4_master CRUD payloads.
 */

const mongoose = require('mongoose');

const VALID_TYPES = ['event', 'parameter'];

/**
 * Validates a GA4 master record body (POST / PUT).
 * @param {any} body - The request body to validate
 * @returns {{ valid: boolean, status: number, message: string }} Validation result
 */
function validateGa4Master(body) {
  const { type, name, value } = body || {};

  // Validate type
  if (!type || !VALID_TYPES.includes(type)) {
    return { valid: false, status: 400, message: 'type must be event or parameter' };
  }

  // Validate name: must be present, trimmed length > 0, raw length <= 100
  if (!name || typeof name !== 'string' || name.trim().length === 0 || name.length > 100) {
    return { valid: false, status: 400, message: 'name is required and must not exceed 100 characters' };
  }

  // Validate value: must be present, trimmed length > 0, raw length <= 100
  if (!value || typeof value !== 'string' || value.trim().length === 0 || value.length > 100) {
    return { valid: false, status: 400, message: 'value is required and must not exceed 100 characters' };
  }

  return { valid: true, status: 200, message: '' };
}

/**
 * Checks whether the given string is a valid MongoDB ObjectId.
 * @param {any} id - The value to check
 * @returns {boolean} True if the id is a valid ObjectId, false otherwise
 */
function validateObjectId(id) {
  return mongoose.Types.ObjectId.isValid(id);
}

module.exports = { validateGa4Master, validateObjectId };
