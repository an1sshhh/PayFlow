// BINs are 6 to 12 digits and never start with 0, so a BIN's numeric value has as many digits as
// the BIN itself. Local copy for this page (the overlap rule the API applies to BIN ranges).
const MAX_BIN_LENGTH = 12;

function binLength(value: number): number {
  return String(Math.trunc(value)).length;
}

/**
 * The 12-digit card prefixes a BIN span covers: 'from' padded with zeros and 'to' padded with
 * nines. BINs of different lengths cannot be compared as plain numbers (the range 411111-411119
 * covers 411111000000), but padded spans can.
 */
function toPrefixSpan(from: number, to: number): [number, number] {
  const fromScale = 10 ** Math.max(0, MAX_BIN_LENGTH - binLength(from));
  const toScale = 10 ** Math.max(0, MAX_BIN_LENGTH - binLength(to));
  return [from * fromScale, to * toScale + (toScale - 1)];
}

/** Inclusive overlap between two BIN spans, whatever their lengths: true when any card number would match both. */
export function binSpansOverlap(aFrom: number, aTo: number, bFrom: number, bTo: number): boolean {
  const [aStart, aEnd] = toPrefixSpan(aFrom, aTo);
  const [bStart, bEnd] = toPrefixSpan(bFrom, bTo);
  return aStart <= bEnd && aEnd >= bStart;
}
