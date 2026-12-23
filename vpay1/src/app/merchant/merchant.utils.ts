import { WritableSignal } from '@angular/core';

import { ToasterService } from '../shared/services';
import { apiErrorMessage, isApiPending } from '../shared/utils';

/** A loose email check for recipient lists (the API validates again). */
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Error handler of a planned endpoint (no backend yet): a missing route shows the
 * api-pending banner, anything else is toasted.
 */
export function plannedError(
  error: unknown,
  pending: WritableSignal<boolean>,
  toaster: ToasterService,
  fallback?: string,
): void {
  if (isApiPending(error)) {
    pending.set(true);
    return;
  }
  toaster.error(apiErrorMessage(error, fallback));
}

/** The object form of an unknown payload, or an empty object. */
export function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function readString(source: Record<string, unknown>, key: string, fallback = ''): string {
  const value = source[key];
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return fallback;
}

export function readBool(source: Record<string, unknown>, key: string, fallback = false): boolean {
  const value = source[key];
  if (typeof value === 'boolean') {
    return value;
  }
  if (value === 'true' || value === 1 || value === '1' || value === 'Y') {
    return true;
  }
  if (value === 'false' || value === 0 || value === '0' || value === 'N') {
    return false;
  }
  return fallback;
}

export function readNumber(
  source: Record<string, unknown>,
  key: string,
  fallback: number | null = null,
): number | null {
  const value = source[key];
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return fallback;
}

/** Splits a pasted list on commas, semicolons, spaces and new lines (trimmed, unique). */
export function splitList(text: string): string[] {
  const seen = new Set<string>();
  for (const part of text.split(/[\s,;]+/)) {
    const value = part.trim();
    if (value) {
      seen.add(value);
    }
  }
  return [...seen];
}

/** "https://" is added when the URL has no scheme. */
export function normalizeUrl(value: string): string {
  const text = value.trim();
  if (!text) {
    return '';
  }
  return /^https?:\/\//i.test(text) ? text : `https://${text}`;
}

/** Parses JSON text into an object, or null when it is not a JSON object. */
export function parseJsonObject(text: string): Record<string, unknown> | null {
  if (!text.trim()) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** The image format from a file's first bytes (the extension can lie), or null. */
export function detectImageFormat(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return 'image/gif';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

/** Checks an image upload: size and real format. Resolves an error message or null. */
export async function validateImageFile(
  file: File,
  maxBytes: number,
  allowed: readonly string[],
): Promise<string | null> {
  if (file.size > maxBytes) {
    return `File size exceeds ${Math.round(maxBytes / (1024 * 1024))}MB limit. Please upload a smaller file.`;
  }
  try {
    const format = detectImageFormat(new Uint8Array(await file.slice(0, 12).arrayBuffer()));
    if (!format || !allowed.includes(format)) {
      const names = allowed.map((type) => type.replace('image/', '').toUpperCase()).join(', ');
      return `This file is not an allowed image (${names}).`;
    }
    return null;
  } catch {
    return 'Could not read the selected file.';
  }
}
