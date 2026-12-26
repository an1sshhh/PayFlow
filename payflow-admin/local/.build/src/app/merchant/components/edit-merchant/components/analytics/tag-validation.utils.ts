/**
 * Pure validation utilities for GA4 tag management.
 * Extracted for testability without Angular TestBed.
 */

export interface TagFormData {
  name: string;
  tag: string;
}

export interface TagFormErrors {
  name: string;
  tag: string;
}

export interface TagValidationResult {
  isValid: boolean;
  errors: TagFormErrors;
}

/**
 * Sanitizes input by stripping HTML tags.
 * Matches the existing pattern in the codebase.
 */
export function sanitizeInput(value: string): string {
  if (!value) return '';
  return value.replace(/<[^>]*>/g, '');
}

/**
 * Validates tag form data according to GA4 tag requirements:
 * - Tag name: 1-50 non-empty characters (after sanitization)
 * - Google Tag ID: must match pattern G-[A-Za-z0-9]{1,28}
 *
 * Returns validation result with errors for each invalid field.
 */
export function validateTagForm(formData: TagFormData): TagValidationResult {
  const errors: TagFormErrors = { name: '', tag: '' };
  let isValid = true;

  const sanitizedName = sanitizeInput(formData.name);
  const sanitizedTag = sanitizeInput(formData.tag);

  if (!sanitizedName || sanitizedName.length < 1 || sanitizedName.length > 50) {
    errors.name = 'Tag name must be between 1 and 50 characters';
    isValid = false;
  }

  if (!sanitizedTag) {
    errors.tag = 'Google Tag ID is required';
    isValid = false;
  } else if (!/^G-[A-Za-z0-9]{1,28}$/.test(sanitizedTag)) {
    errors.tag = 'Google Tag ID must match the format G- followed by 1 to 28 alphanumeric characters';
    isValid = false;
  }

  return { isValid, errors };
}
