/** Reads a nested value by a dotted path: getByPath(payment, 'customer.email'). */
export function getByPath(source: unknown, path: string): unknown {
  if (source === null || source === undefined || !path) {
    return undefined;
  }
  let current: unknown = source;
  for (const segment of path.split('.')) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/** "PARTIALLY_REFUNDED" -> "Partially refunded"; "payment.captured" stays as it is. */
export function humanize(value: string | null | undefined): string {
  if (!value) {
    return '';
  }
  if (!/^[A-Z0-9_]+$/.test(value) && !/^[a-z0-9]+(_[a-z0-9]+)+$/.test(value)) {
    return value;
  }
  const words = value.toLowerCase().split('_').join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Display name of a gateway code when the gateway row (with its `name`) is not at hand:
 * the code humanized (`razorpay` -> "Razorpay", `some_code` -> "Some code"). Pages that load
 * `GET /gateways` show `name`.
 */
export function gatewayLabel(code: string | null | undefined): string {
  if (!code) {
    return '-';
  }
  const words = code.toLowerCase().split('_').filter(Boolean).join(' ');
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : code;
}

/** Removes keys whose value is undefined, null, '' or an empty array (for request bodies). */
export function compact<T extends object>(source: T): Partial<T> {
  const result: Partial<T> = {};
  for (const key of Object.keys(source) as Array<keyof T>) {
    const value = source[key];
    const isEmptyArray = Array.isArray(value) && value.length === 0;
    if (value !== undefined && value !== null && value !== '' && !isEmptyArray) {
      result[key] = value;
    }
  }
  return result;
}

let sequence = 0;

/** Unique DOM id for label / control association. */
export function uniqueId(prefix = 'pf'): string {
  sequence += 1;
  return `${prefix}-${sequence}`;
}
