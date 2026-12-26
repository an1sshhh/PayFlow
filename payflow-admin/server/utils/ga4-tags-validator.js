/**
 * GA4 Tags Validation Utility
 * Extracted validation logic for ga4Tags payload to enable unit/property testing.
 */

const TAG_ID_REGEX = /^G-[A-Za-z0-9]{1,28}$/;

/**
 * Validates a ga4Tags payload.
 * @param {any} ga4Tags - The payload to validate
 * @returns {{ valid: boolean, error?: string }} Validation result
 */
function validateGa4Tags(ga4Tags) {
  if (!ga4Tags || !Array.isArray(ga4Tags)) {
    return { valid: false, error: 'ga4Tags must be an array' };
  }

  if (ga4Tags.length > 20) {
    return { valid: false, error: 'Maximum 20 tags allowed' };
  }

  for (let i = 0; i < ga4Tags.length; i++) {
    const tag = ga4Tags[i];

    if (!tag.uuid) {
      return { valid: false, error: 'Field uuid is required' };
    }

    if (!tag.name || typeof tag.name !== 'string' || tag.name.trim().length === 0) {
      return { valid: false, error: 'Field name is required' };
    }

    if (tag.name.length > 50) {
      return { valid: false, error: 'Field name exceeds maximum length' };
    }

    if (!tag.tag || typeof tag.tag !== 'string' || tag.tag.trim().length === 0) {
      return { valid: false, error: 'Field tag is required' };
    }

    if (!TAG_ID_REGEX.test(tag.tag)) {
      return { valid: false, error: 'Tag ID must match format G-XXXXXXXXXX' };
    }

    if (tag.isActive !== undefined && typeof tag.isActive !== 'boolean') {
      return { valid: false, error: 'Field isActive must be a boolean' };
    }

    if (tag.parameters) {
      if (!Array.isArray(tag.parameters)) {
        return { valid: false, error: 'Parameters must be an array' };
      }

      if (tag.parameters.length > 30) {
        return { valid: false, error: 'Maximum 30 parameters per tag' };
      }

      for (let j = 0; j < tag.parameters.length; j++) {
        const param = tag.parameters[j];

        if (!param.uuid) {
          return { valid: false, error: 'Field uuid is required' };
        }

        if (!param.name || typeof param.name !== 'string' || param.name.trim().length === 0) {
          return { valid: false, error: 'Field name is required' };
        }

        if (param.name.length > 100) {
          return { valid: false, error: 'Field name exceeds maximum length' };
        }

        if (!param.parameter || typeof param.parameter !== 'string' || param.parameter.trim().length === 0) {
          return { valid: false, error: 'Field parameter is required' };
        }

        if (param.parameter.length > 500) {
          return { valid: false, error: 'Field parameter exceeds maximum length' };
        }

        if (!param.event || typeof param.event !== 'string' || param.event.trim().length === 0) {
          return { valid: false, error: 'Field event is required' };
        }

        if (param.event.length > 100) {
          return { valid: false, error: 'Field event exceeds maximum length' };
        }

        if (param.isActive !== undefined && typeof param.isActive !== 'boolean') {
          return { valid: false, error: 'Field isActive must be a boolean' };
        }
      }
    }
  }

  return { valid: true };
}

/**
 * Normalizes a valid ga4Tags array for persistence.
 * @param {Array} ga4Tags - A validated ga4Tags array
 * @returns {Array} Normalized tags ready for storage
 */
function normalizeGa4Tags(ga4Tags) {
  return ga4Tags.map(tag => ({
    uuid: tag.uuid,
    name: tag.name.trim(),
    tag: tag.tag.trim(),
    isActive: tag.isActive !== undefined ? tag.isActive : true,
    parameters: (tag.parameters || []).map(param => ({
      uuid: param.uuid,
      name: param.name.trim(),
      parameter: param.parameter.trim(),
      event: param.event.trim(),
      isActive: param.isActive !== undefined ? param.isActive : true,
    })),
  }));
}

module.exports = { validateGa4Tags, normalizeGa4Tags, TAG_ID_REGEX };
