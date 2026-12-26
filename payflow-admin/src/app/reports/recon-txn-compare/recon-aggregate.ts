import type { ReconCompareRow } from './recon-txn-compare.component';

/**
 * One-pass summary of Recon Transaction Compare rows. Rows are fed in one at a time (`add`) and only
 * counters, per-terminal / per-hour tallies and the worst `limit` exceptions are kept, so memory does
 * not grow with the number of rows. Pure TypeScript with no DOM access: the same file is bundled for
 * the server (see server/reports-server/utils/reconCompareReportPdfHelper.js).
 */

/** Exceptions listed in full in the PDF; the rest are only counted. */
export const EXCEPTION_LIMIT = 2000;
/** Matched / not-compared records listed in the PDF (newest first); the rest are only counted. */
export const OTHERS_LIMIT = 20000;

export type Verdict = 'match' | 'mismatch' | 'none';

export interface Flags { amount: boolean | null; points: boolean | null; status: boolean | null; }

export interface ExceptionItem {
  row: ReconCompareRow;
  flags: Flags;
  terminal: string;
  /** |PayFlow amount - Recon amount| when both exist, otherwise 0. */
  variance: number;
  /** How many of the three checks (amount, points, status) differ. */
  failed: number;
}

/** A matched or not-compared record kept for the PDF's compact listing. */
export interface ListedRecord {
  row: ReconCompareRow;
  flags: Flags;
  verdict: 'match' | 'none';
  terminal: string;
}

export interface TerminalStat {
  name: string;
  records: number;
  matched: number;
  mismatched: number;
  notCompared: number;
  /** Sum of |PayFlow amount - Recon amount| over this terminal's records. */
  variance: number;
  /** PayFlow and Recon amount totals over the records that have both (so they are comparable). */
  payflow: number;
  recon: number;
  /** PayFlow and Recon points totals over the terminal's records that have that side (a side with no points counts as 0). */
  payflowPoints: number;
  reconPoints: number;
  /** Records where each check differs. */
  byField: { amount: number; points: number; status: number };
}

export interface Bucket { label: string; matched: number; mismatched: number; none: number; }

export interface StatusMatrix {
  /** Same labels on both axes. */
  labels: string[];
  /** cells[payflowStatus][reconStatus] */
  cells: number[][];
}

/** Transactions of one PayFlow status, and the sum of their PayFlow amounts. */
export interface StatusCell { count: number; amount: number; }

/** Counts and amounts by terminal and by PayFlow status (the summary page). */
/** One side of the breakdown: records and amount, then the same under each status column. */
export interface SideBreakdown { count: number; amount: number; cells: StatusCell[]; }

export interface StatusSummary {
  /** Column order shared by every `cells` array: lifecycle order, "NO ORDER" / "NO RECON" and "OTHER" last. The union of both sides' statuses. */
  statuses: string[];
  /** Busiest terminal first. `count`/`amount`/`cells` are the PayFlow side (order status, PayFlow amount); `recon` is the recon file's side (recon status, recon amount). */
  terminals: { name: string; count: number; amount: number; cells: StatusCell[]; recon: SideBreakdown }[];
  totals: { count: number; amount: number; cells: StatusCell[]; recon: SideBreakdown };
}

/** A status cell of the comparison: transactions, amount and redeemed points. */
export interface CompareCell extends StatusCell { points: number; }

/** Records that matched, need attention, or could not be compared (no PayFlow order or nothing to check); the three add up to the records. */
export interface MatchResult { matched: number; attention: number; notCompared: number; }

/**
 * One status inside a terminal: what PayFlow says (order status) against what the recon record says.
 * `result` is the match result of the records whose PayFlow status this is (all records, not only those with amounts).
 */
export interface StatusCompareRow { status: string; payflow: CompareCell; recon: CompareCell; result: MatchResult; /** This status within the terminal, split by payment type. */ payments: PaymentCompareRow[]; }

export interface StatusCompareGroup {
  name: string;
  payflow: CompareCell;
  recon: CompareCell;
  result: MatchResult;
  /** Statuses that occur on either side, in lifecycle order. */
  rows: StatusCompareRow[];
}

/** PayFlow vs Recon grouped by terminal, then status. PayFlow counts the records that have an order with an amount, Recon those that have a recon status and amount, each under its own status. */
export interface StatusCompare {
  /** Busiest terminal first. */
  groups: StatusCompareGroup[];
  totals: { payflow: CompareCell; recon: CompareCell; result: MatchResult };
}

/** One payment type: its orders on the PayFlow side against the recon records paired with them on the Txn ID (the recon file has no payment type of its own); "NO ORDER" holds the recon records with no order. */
export interface PaymentCompareRow { type: string; payflow: CompareCell; recon: CompareCell; result: MatchResult; }

export interface ReconReportModel {
  total: number;
  matched: number;
  mismatched: number;
  notCompared: number;
  byField: { amount: number; points: number; status: number };
  /** Which combination of checks differs, most common first (e.g. "Amount + Status"). */
  kinds: { label: string; n: number }[];
  statusMatrix: StatusMatrix;
  timeline: { title: string; hourly: boolean; buckets: Bucket[] } | null;
  /** Most exceptions first. */
  terminals: TerminalStat[];
  value: {
    /** Records that have both a PayFlow and a Recon amount. */
    comparable: number;
    payflow: number;
    recon: number;
    payflowHigher: { sum: number; n: number };
    reconHigher: { sum: number; n: number };
  };
  statusSummary: StatusSummary;
  statusCompare: StatusCompare;
  /** Every status (lifecycle order) split by payment type: PayFlow under its order status, Recon under its own status, the payment type being the paired order's. */
  statusPaymentCompare: { status: string; payments: PaymentCompareRow[] }[];
  /** Worst first, at most `limit`. */
  exceptions: ExceptionItem[];
  /** Exceptions that are counted but not listed. */
  unlisted: number;
  /** Matched and not-compared records, in the order they were added (newest first when streamed that way). */
  others: ListedRecord[];
  /** Matched / not-compared records that are counted but not listed. */
  othersUnlisted: number;
}

const POINTS_TYPES = new Set(['POINTS+CARD', 'POINTS', 'POINT_TO_POINT']);
const normType = (t: string) => String(t || '').trim().toUpperCase().replace(/\s+/g, '');
export const isPointsType = (r: ReconCompareRow) => POINTS_TYPES.has(normType(r.payflow_payment_type));

const IST_OFFSET_MS = 330 * 60 * 1000;
const HOUR_MS = 3600 * 1000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MATRIX_SIZE = 7;
const MISSING = 'MISSING';
const NO_ORDER = 'NO ORDER';
const NO_RECON = 'NO RECON';
const OTHER = 'OTHER';
/** Most status columns on the summary page; only beyond this are the least common ones folded into OTHER. */
const SUMMARY_STATUSES = 14;
const LIFECYCLE = ['CAPTURED', 'PENDING', 'INIT', 'FAIL', 'REFUNDED', 'PARTIAL_REFUNDED', 'CHARGEBACK'];

const cents = (n: number) => Math.round(n * 100);

/** Verdict and flags for a row: any differing check makes it a mismatch. */
export function judge(row: ReconCompareRow): { flags: Flags; verdict: Verdict } {
  const flags: Flags = { amount: row.recon_amount_match, points: row.recon_points_match, status: row.recon_status_match };
  const list = [flags.amount, flags.points, flags.status];
  const verdict: Verdict = list.includes(false) ? 'mismatch' : list.includes(true) ? 'match' : 'none';
  return { flags, verdict };
}

/** The PayFlow figure the amount check really compares (points payments use the gross amount). */
export function payflowCompareAmount(row: ReconCompareRow): number | null {
  const v = isPointsType(row) ? row.payflow_old_amount : row.payflow_new_amount;
  return v == null ? null : Number(v);
}

function terminalOf(row: ReconCompareRow): string {
  return [row.payflow_terminal_name, row.recon_terminal_name].find((n) => n && n !== '-') || 'Unassigned';
}

/** Orders exceptions: bigger amount difference first, then more failed checks, then bigger amount. */
function severity(a: ExceptionItem & { magnitude: number }, b: ExceptionItem & { magnitude: number }): number {
  return a.variance - b.variance || a.failed - b.failed || a.magnitude - b.magnitude;
}

type Ranked = ExceptionItem & { magnitude: number };

export interface ReconAggregator {
  add(row: ReconCompareRow): void;
  finish(): ReconReportModel;
}

export function createReconAggregator(opts: { limit?: number; othersLimit?: number } = {}): ReconAggregator {
  const limit = Math.max(0, opts.limit ?? EXCEPTION_LIMIT);
  const othersLimit = Math.max(0, opts.othersLimit ?? OTHERS_LIMIT);
  const others: ListedRecord[] = [];

  let total = 0;
  let matched = 0;
  let mismatched = 0;
  let notCompared = 0;
  const byField = { amount: 0, points: 0, status: 0 };
  const kinds = new Map<string, number>();
  const terminals = new Map<string, TerminalStat & { varianceCents: number; payflowCents: number; reconCents: number; payflowPointsCents: number; reconPointsCents: number }>();
  const hours = new Map<number, [number, number, number]>();
  const pairs = new Map<string, number>();
  const statusFreq = new Map<string, number>();
  const byTerminalCompare = new Map<string, Map<string, [number, number, number, number, number, number, number, number, number]>>();
  type Cell9 = [number, number, number, number, number, number, number, number, number];
  const byStatusPayment = new Map<string, Map<string, Cell9>>();
  /** terminal -> status -> payment type */
  const byTerminalStatusPayment = new Map<string, Map<string, Map<string, Cell9>>>();
  const byTerminalStatus = new Map<string, { count: number; cents: number; status: Map<string, [number, number]>; rcount: number; rcents: number; rstatus: Map<string, [number, number]> }>();
  const value = { comparable: 0, payflow: 0, recon: 0, payflowHigher: { sum: 0, n: 0 }, reconHigher: { sum: 0, n: 0 } };

  // Min-heap of the `limit` most severe exceptions: the root is the least severe one kept.
  const heap: Ranked[] = [];
  const siftUp = (i: number) => {
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (severity(heap[i], heap[p]) >= 0) break;
      [heap[i], heap[p]] = [heap[p], heap[i]];
      i = p;
    }
  };
  const siftDown = (i: number) => {
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let s = i;
      if (l < heap.length && severity(heap[l], heap[s]) < 0) s = l;
      if (r < heap.length && severity(heap[r], heap[s]) < 0) s = r;
      if (s === i) return;
      [heap[i], heap[s]] = [heap[s], heap[i]];
      i = s;
    }
  };
  const keep = (item: Ranked) => {
    if (limit === 0) return;
    if (heap.length < limit) { heap.push(item); siftUp(heap.length - 1); return; }
    if (severity(item, heap[0]) > 0) { heap[0] = item; siftDown(0); }
  };

  const statusOf = (s: string) => (!s || s === '-' ? MISSING : String(s).toUpperCase());

  function add(row: ReconCompareRow): void {
    const { flags, verdict } = judge(row);
    const terminal = terminalOf(row);
    total++;

    let t = terminals.get(terminal);
    if (!t) {
      t = { name: terminal, records: 0, matched: 0, mismatched: 0, notCompared: 0, variance: 0, varianceCents: 0, payflow: 0, recon: 0, payflowCents: 0, reconCents: 0, payflowPoints: 0, reconPoints: 0, payflowPointsCents: 0, reconPointsCents: 0, byField: { amount: 0, points: 0, status: 0 } };
      terminals.set(terminal, t);
    }
    t.records++;

    // Amount difference (also feeds the value totals).
    const v = payflowCompareAmount(row);
    const r = row.recon_new_amount == null ? null : Number(row.recon_new_amount);
    let diffCents = 0;
    /** PayFlow and Recon amounts in cents when the record has both (the value totals count only these). */
    let pair: [number, number] | null = null;
    if (v !== null && r !== null && !Number.isNaN(v) && !Number.isNaN(r)) {
      const vc = cents(v);
      const rc = cents(r);
      diffCents = Math.abs(vc - rc);
      pair = [vc, rc];
      value.comparable++;
      value.payflow += vc;
      value.recon += rc;
      t.payflowCents += vc;
      t.reconCents += rc;
      if (vc > rc) { value.payflowHigher.sum += vc - rc; value.payflowHigher.n++; }
      else if (rc > vc) { value.reconHigher.sum += rc - vc; value.reconHigher.n++; }
    }

    const vs = statusOf(row.payflow_status);
    const rs = statusOf(row.recon_status);

    // Count and PayFlow amount by terminal and PayFlow status.
    const key = vs === MISSING ? NO_ORDER : vs.replace(/\s+/g, '_');
    const amountCents = cents(Number(row.payflow_new_amount) || 0);
    let tally = byTerminalStatus.get(terminal);
    if (!tally) { tally = { count: 0, cents: 0, status: new Map(), rcount: 0, rcents: 0, rstatus: new Map() }; byTerminalStatus.set(terminal, tally); }
    tally.count++; tally.cents += amountCents;
    const cell = tally.status.get(key) ?? [0, 0];
    cell[0]++; cell[1] += amountCents;
    tally.status.set(key, cell);

    // The same record from the recon file's side: its own status and amount.
    const reconStatus = rs === MISSING ? NO_RECON : rs.replace(/\s+/g, '_');
    const reconCents = cents(Number(row.recon_new_amount) || 0);
    tally.rcount++; tally.rcents += reconCents;
    const rcell = tally.rstatus.get(reconStatus) ?? [0, 0];
    rcell[0]++; rcell[1] += reconCents;
    tally.rstatus.set(reconStatus, rcell);

    // Comparison by terminal and status. Each side is counted under its own status: PayFlow under the order's status
    // ("NO ORDER" when there is none), Recon under the recon file's status. Every record counts, whether or not it
    // carries an amount (a failed transaction often has none); the amounts add up what each side has. So a status row's
    // Transactions difference is the records one side holds under that status and the other under another. The status
    // rows add up to the terminal row and the terminal rows to the total. The match result counts every record under
    // its PayFlow status.
    // Points are a points-payment figure: the recon file can carry large values on CARD payments that have no PayFlow
    // points (the web table's points check ignores them too), so they count only for Points, Points + CARD and POINT_TO_POINT.
    const pointsPay = vs !== MISSING && isPointsType(row);
    const payflowPts = pointsPay ? cents(Number(row.payflow_points) || 0) : 0;
    const reconPts = pointsPay ? cents(Number(row.recon_points) || 0) : 0;
    let cmp = byTerminalCompare.get(terminal);
    if (!cmp) { cmp = new Map(); byTerminalCompare.set(terminal, cmp); }
    const vCell = cmp.get(key) ?? [0, 0, 0, 0, 0, 0, 0, 0, 0];
    cmp.set(key, vCell);
    if (verdict === 'match') vCell[6]++;
    else if (verdict === 'mismatch') vCell[7]++;
    else vCell[8]++;
    if (vs !== MISSING) {
      const vp = payflowPts;
      t.payflowPointsCents += vp;
      vCell[4] += vp;
      vCell[0]++;
      if (v !== null && !Number.isNaN(v)) vCell[1] += cents(v);
    }
    if (rs !== MISSING) {
      const rp = reconPts;
      t.reconPointsCents += rp;
      const reconKey = rs.replace(/\s+/g, '_');
      const rCell = cmp.get(reconKey) ?? [0, 0, 0, 0, 0, 0, 0, 0, 0];
      rCell[5] += rp;
      rCell[2]++;
      if (r !== null && !Number.isNaN(r)) rCell[3] += cents(r);
      cmp.set(reconKey, rCell);
    }

    // Payment type is an attribute of the order; the recon record follows its order on the Txn ID.
    const payType = String(row.payflow_payment_type ?? '').trim();
    const ptKey = vs === MISSING ? NO_ORDER : payType && payType !== '-' ? payType : 'UNKNOWN';
    // Status + payment type (all terminals, and within each terminal): PayFlow's side under the order status, Recon's under the recon status.
    let tsp = byTerminalStatusPayment.get(terminal);
    if (!tsp) { tsp = new Map(); byTerminalStatusPayment.set(terminal, tsp); }
    const spCells = (statusKey: string): Cell9[] => [byStatusPayment, tsp as Map<string, Map<string, Cell9>>].map((book) => {
      let m = book.get(statusKey);
      if (!m) { m = new Map(); book.set(statusKey, m); }
      const c = m.get(ptKey) ?? ([0, 0, 0, 0, 0, 0, 0, 0, 0] as Cell9);
      m.set(ptKey, c);
      return c;
    });
    for (const sv of spCells(key)) {
      if (verdict === 'match') sv[6]++;
      else if (verdict === 'mismatch') sv[7]++;
      else sv[8]++;
      if (vs !== MISSING) {
        sv[0]++;
        sv[4] += payflowPts;
        if (v !== null && !Number.isNaN(v)) sv[1] += cents(v);
      }
    }
    if (rs !== MISSING) {
      for (const sr of spCells(rs.replace(/\s+/g, '_'))) {
        sr[2]++;
        sr[5] += reconPts;
        if (r !== null && !Number.isNaN(r)) sr[3] += cents(r);
      }
    }

    pairs.set(`${vs}\u0000${rs}`, (pairs.get(`${vs}\u0000${rs}`) || 0) + 1);
    statusFreq.set(vs, (statusFreq.get(vs) || 0) + 1);
    statusFreq.set(rs, (statusFreq.get(rs) || 0) + 1);

    const ts = new Date(row.createdAt as any).getTime();
    if (!Number.isNaN(ts)) {
      const key = Math.floor((ts + IST_OFFSET_MS) / HOUR_MS);
      let h = hours.get(key);
      if (!h) { h = [0, 0, 0]; hours.set(key, h); }
      h[verdict === 'match' ? 0 : verdict === 'mismatch' ? 1 : 2]++;
    }

    if (verdict === 'mismatch') {
      mismatched++; t.mismatched++;
      t.varianceCents += diffCents;
      const failedNames: string[] = [];
      if (flags.amount === false) { byField.amount++; t.byField.amount++; failedNames.push('Amount'); }
      if (flags.points === false) { byField.points++; t.byField.points++; failedNames.push('Points'); }
      if (flags.status === false) { byField.status++; t.byField.status++; failedNames.push('Status'); }
      const kind = failedNames.join(' + ');
      kinds.set(kind, (kinds.get(kind) || 0) + 1);
      keep({
        row, flags, terminal,
        variance: diffCents / 100,
        failed: failedNames.length,
        magnitude: Math.max(Math.abs(v ?? 0), Math.abs(r ?? 0)),
      });
    } else {
      if (verdict === 'match') { matched++; t.matched++; } else { notCompared++; t.notCompared++; }
      if (others.length < othersLimit) others.push({ row, flags, verdict, terminal });
    }
  }

  function finish(): ReconReportModel {
    const exceptions: ExceptionItem[] = heap
      .slice()
      .sort((a, b) => severity(b, a))
      .map(({ magnitude: _m, ...item }) => item);

    const terminalList: TerminalStat[] = [...terminals.values()]
      .map(({ varianceCents, payflowCents, reconCents, payflowPointsCents, reconPointsCents, ...t }) => ({
        ...t, variance: varianceCents / 100, payflow: payflowCents / 100, recon: reconCents / 100,
        payflowPoints: payflowPointsCents / 100, reconPoints: reconPointsCents / 100,
      }))
      .sort((x, y) => y.mismatched - x.mismatched || y.records - x.records || x.name.localeCompare(y.name));

    return {
      total, matched, mismatched, notCompared, byField,
      kinds: [...kinds.entries()].map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n || a.label.localeCompare(b.label)),
      statusMatrix: buildMatrix(pairs, statusFreq),
      timeline: buildTimeline(hours),
      statusSummary: buildStatusSummary(byTerminalStatus),
      statusCompare: buildStatusCompare(byTerminalCompare, byTerminalStatusPayment),
      statusPaymentCompare: [...byStatusPayment.entries()]
        .sort((a, b) => statusRank(a[0]) - statusRank(b[0]) || a[0].localeCompare(b[0]))
        .map(([status, m]) => ({ status, payments: buildPaymentCompare(m) })),
      terminals: terminalList,
      value: {
        comparable: value.comparable,
        payflow: value.payflow / 100,
        recon: value.recon / 100,
        payflowHigher: { sum: value.payflowHigher.sum / 100, n: value.payflowHigher.n },
        reconHigher: { sum: value.reconHigher.sum / 100, n: value.reconHigher.n },
      },
      exceptions,
      unlisted: Math.max(0, mismatched - exceptions.length),
      others,
      othersUnlisted: Math.max(0, matched + notCompared - others.length),
    };
  }

  return { add, finish };
}

/** Convenience for callers that already hold all rows (e.g. the scheduled report). */
export function aggregateRows(rows: ReconCompareRow[], opts: { limit?: number; othersLimit?: number } = {}): ReconReportModel {
  const agg = createReconAggregator(opts);
  for (const row of rows) agg.add(row);
  return agg.finish();
}

// ── status matrix ────────────────────────────────────────────
function buildMatrix(pairs: Map<string, number>, freq: Map<string, number>): StatusMatrix {
  const ranked = [...freq.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([s]) => s);
  let labels = ranked;
  if (ranked.length > MATRIX_SIZE) {
    const head = ranked.slice(0, MATRIX_SIZE - 1);
    // A record with no PayFlow order must stay visible on its own row.
    if (ranked.includes(MISSING) && !head.includes(MISSING)) head[head.length - 1] = MISSING;
    labels = [...head, 'OTHER'];
  }
  const index = new Map(labels.map((l, i) => [l, i]));
  const at = (s: string) => index.get(s) ?? labels.length - 1;
  const cells = labels.map(() => labels.map(() => 0));
  for (const [key, n] of pairs) {
    const [v, r] = key.split('\u0000');
    cells[at(v)][at(r)] += n;
  }
  return { labels, cells };
}

// ── status summary ───────────────────────────────────────────
function statusRank(s: string): number {
  if (s === NO_ORDER || s === NO_RECON) return 99;
  if (s === OTHER) return 98;
  const i = LIFECYCLE.indexOf(s);
  return i === -1 ? 50 : i;
}

function buildStatusSummary(byTerminal: Map<string, { count: number; cents: number; status: Map<string, [number, number]>; rcount: number; rcents: number; rstatus: Map<string, [number, number]> }>): StatusSummary {
  // Statuses are the union of both sides, so PayFlow and Recon rows line up under the same columns.
  const freq = new Map<string, number>();
  for (const t of byTerminal.values()) {
    for (const [st, [n]] of t.status) freq.set(st, (freq.get(st) || 0) + n);
    for (const [st, [n]] of t.rstatus) freq.set(st, (freq.get(st) || 0) + n);
  }

  const byCount = [...freq.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([st]) => st);
  const folded = byCount.length > SUMMARY_STATUSES;
  const head = folded ? byCount.slice(0, SUMMARY_STATUSES - 1) : byCount;
  // CAPTURED feeds the performance figures, so it is never folded away.
  if (folded && byCount.includes('CAPTURED') && !head.includes('CAPTURED')) head[head.length - 1] = 'CAPTURED';
  const kept = new Set(head);
  const statuses = [...kept, ...(folded ? [OTHER] : [])].sort((a, b) => statusRank(a) - statusRank(b) || a.localeCompare(b));
  const column = new Map(statuses.map((st, i) => [st, i]));

  const emptyCells = () => statuses.map(() => ({ count: 0, cents: 0 }));
  const publish = (cells: { count: number; cents: number }[]): StatusCell[] => cells.map((c) => ({ count: c.count, amount: c.cents / 100 }));
  const totalCells = emptyCells();
  const totalRecon = emptyCells();
  let totalCount = 0;
  let totalCents = 0;
  let totalRCount = 0;
  let totalRCents = 0;

  const terminals = [...byTerminal.entries()].map(([name, t]) => {
    const cells = emptyCells();
    for (const [st, [n, c]] of t.status) {
      const i = column.get(kept.has(st) ? st : OTHER)!;
      cells[i].count += n; cells[i].cents += c;
      totalCells[i].count += n; totalCells[i].cents += c;
    }
    const rcells = emptyCells();
    for (const [st, [n, c]] of t.rstatus) {
      const i = column.get(kept.has(st) ? st : OTHER)!;
      rcells[i].count += n; rcells[i].cents += c;
      totalRecon[i].count += n; totalRecon[i].cents += c;
    }
    totalCount += t.count; totalCents += t.cents;
    totalRCount += t.rcount; totalRCents += t.rcents;
    return {
      name, count: t.count, amount: t.cents / 100, cells: publish(cells),
      recon: { count: t.rcount, amount: t.rcents / 100, cells: publish(rcells) },
    };
  }).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, undefined, { numeric: true }));

  return {
    statuses,
    terminals,
    totals: {
      count: totalCount, amount: totalCents / 100, cells: publish(totalCells),
      recon: { count: totalRCount, amount: totalRCents / 100, cells: publish(totalRecon) },
    },
  };
}

function buildStatusCompare(byTerminal: Map<string, Map<string, [number, number, number, number, number, number, number, number, number]>>, payments: Map<string, Map<string, Map<string, [number, number, number, number, number, number, number, number, number]>>>): StatusCompare {
  const cell = (n: number, c: number, p: number): CompareCell => ({ count: n, amount: c / 100, points: p / 100 });
  const totals = { vn: 0, vc: 0, vp: 0, rn: 0, rc: 0, rp: 0, m: 0, x: 0, u: 0 };
  const groups: StatusCompareGroup[] = [...byTerminal.entries()].map(([name, statuses]) => {
    const g = { vn: 0, vc: 0, vp: 0, rn: 0, rc: 0, rp: 0, m: 0, x: 0, u: 0 };
    const rows: StatusCompareRow[] = [...statuses.entries()]
      // A status with nothing to show (e.g. NO ORDER records that were not compared at all) gets no row.
      .filter(([, c]) => c.some((n) => n !== 0))
      .sort((a, b) => statusRank(a[0]) - statusRank(b[0]) || a[0].localeCompare(b[0]))
      .map(([status, [vn, vc, rn, rc, vp, rp, m, x, u]]) => {
        g.vn += vn; g.vc += vc; g.vp += vp; g.rn += rn; g.rc += rc; g.rp += rp; g.m += m; g.x += x; g.u += u;
        return { status, payflow: cell(vn, vc, vp), recon: cell(rn, rc, rp), result: { matched: m, attention: x, notCompared: u }, payments: buildPaymentCompare(payments.get(name)?.get(status) ?? new Map()) };
      });
    totals.vn += g.vn; totals.vc += g.vc; totals.vp += g.vp; totals.rn += g.rn; totals.rc += g.rc; totals.rp += g.rp; totals.m += g.m; totals.x += g.x; totals.u += g.u;
    return { name, payflow: cell(g.vn, g.vc, g.vp), recon: cell(g.rn, g.rc, g.rp), result: { matched: g.m, attention: g.x, notCompared: g.u }, rows };
  }).sort((a, b) => b.payflow.count - a.payflow.count || a.name.localeCompare(b.name, undefined, { numeric: true }));
  return {
    groups,
    totals: { payflow: cell(totals.vn, totals.vc, totals.vp), recon: cell(totals.rn, totals.rc, totals.rp), result: { matched: totals.m, attention: totals.x, notCompared: totals.u } },
  };
}

function buildPaymentCompare(byPayment: Map<string, [number, number, number, number, number, number, number, number, number]>): PaymentCompareRow[] {
  const cell = (n: number, c: number, p: number): CompareCell => ({ count: n, amount: c / 100, points: p / 100 });
  return [...byPayment.entries()]
    .map(([type, [vn, vc, rn, rc, vp, rp, m, x, u]]) => ({ type, payflow: cell(vn, vc, vp), recon: cell(rn, rc, rp), result: { matched: m, attention: x, notCompared: u } }))
    .sort((a, b) => Number(a.type === NO_ORDER) - Number(b.type === NO_ORDER) || b.payflow.count - a.payflow.count || a.type.localeCompare(b.type));
}

// ── timeline (IST) ───────────────────────────────────────────
const dateOfDay = (dayIdx: number) => new Date(dayIdx * 864e5);

function buildTimeline(hours: Map<number, [number, number, number]>): ReconReportModel['timeline'] {
  if (hours.size === 0) return null;
  const keys = [...hours.keys()];
  const minDay = Math.floor(Math.min(...keys) / 24);
  const maxDay = Math.floor(Math.max(...keys) / 24);
  const span = maxDay - minDay + 1;
  const empty = (label: string): Bucket => ({ label, matched: 0, mismatched: 0, none: 0 });
  const addTo = (b: Bucket | undefined, c: [number, number, number]) => {
    if (!b) return;
    b.matched += c[0]; b.mismatched += c[1]; b.none += c[2];
  };

  if (span === 1) {
    const buckets = Array.from({ length: 24 }, (_, h) => empty(String(h).padStart(2, '0')));
    for (const [k, c] of hours) addTo(buckets[k - minDay * 24], c);
    return { title: 'Transactions by hour of day (IST)', hourly: true, buckets };
  }

  const keyed = new Map<number, Bucket>();
  const buckets: Bucket[] = [];
  let keyOfDay: (day: number) => number;
  let title: string;

  if (span <= 45) {
    title = 'Transactions per day';
    keyOfDay = (d) => d;
    for (let d = minDay; d <= maxDay; d++) {
      const dt = dateOfDay(d);
      const b = empty(`${dt.getUTCDate()} ${MONTHS[dt.getUTCMonth()]}`);
      keyed.set(d, b); buckets.push(b);
    }
  } else if (span <= 400) {
    title = 'Transactions per week (week starting)';
    const weekStart = (d: number) => d - ((d + 3) % 7);   // 1970-01-01 was a Thursday
    keyOfDay = weekStart;
    for (let s = weekStart(minDay); s <= maxDay; s += 7) {
      const dt = dateOfDay(s);
      const b = empty(`${dt.getUTCDate()} ${MONTHS[dt.getUTCMonth()]}`);
      keyed.set(s, b); buckets.push(b);
    }
  } else {
    title = 'Transactions per month';
    const monthKey = (d: number) => { const dt = dateOfDay(d); return dt.getUTCFullYear() * 12 + dt.getUTCMonth(); };
    keyOfDay = monthKey;
    const first = dateOfDay(minDay);
    const last = dateOfDay(maxDay);
    for (let m = first.getUTCFullYear() * 12 + first.getUTCMonth(); m <= last.getUTCFullYear() * 12 + last.getUTCMonth(); m++) {
      const b = empty(`${MONTHS[m % 12]} ${String(Math.floor(m / 12)).slice(2)}`);
      keyed.set(m, b); buckets.push(b);
    }
  }

  for (const [k, c] of hours) addTo(keyed.get(keyOfDay(Math.floor(k / 24))), c);
  return { title, hourly: false, buckets };
}
