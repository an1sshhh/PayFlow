/**
 * Recon Transaction Compare PDF: the one-pass aggregator must agree with a plain in-memory count,
 * and the renderer must produce a readable PDF whose size does not depend on the number of rows.
 */
const { createReconAggregator } = require('../reports-server/utils/reconCompareReportPdf');
const { generateReconCompareReportPdfBuffer, generateReconCompareReportPdfFromStream } = require('../reports-server/utils/reconCompareReportPdfHelper');

function makeRows(n, seed = 1) {
  let s = seed;
  const rnd = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const statuses = ['CAPTURED', 'FAIL', 'PENDING', 'REFUNDED'];
  const rows = [];
  for (let i = 0; i < n; i++) {
    const amt = Math.round(rnd() * 100000) / 100;
    const hasOrder = rnd() > 0.05;
    const bad = rnd() < 0.2;
    const st = statuses[Math.floor(rnd() * 4)];
    const reconAmt = bad && rnd() < 0.7 ? Math.round((amt + rnd() * 50) * 100) / 100 : amt;
    const reconSt = bad && rnd() < 0.5 ? statuses[Math.floor(rnd() * 4)] : st;
    rows.push({
      id: String(i), payflow_txn_id: hasOrder ? `T${i}` : '-', payflow_mrt_ref_id: `M${i}`, payflow_terminal_id: 'k', payflow_terminal_name: hasOrder ? `Term ${i % 7}` : '-',
      payflow_acq_id: 'A', payflow_payment_type: i % 3 ? 'CARD' : 'Points + CARD', payflow_old_amount: amt, payflow_new_amount: amt, payflow_points: null,
      payflow_status: hasOrder ? st : '-', recon_txn_id: `T${i}`, recon_mrt_ref_id: `M${i}`, recon_terminal_id: 'k', recon_terminal_name: `Term ${i % 7}`,
      recon_new_amount: reconAmt, recon_points: null, recon_status: reconSt,
      recon_amount_match: hasOrder ? amt === reconAmt : null, recon_points_match: null, recon_status_match: hasOrder ? st === reconSt : null,
      createdAt: new Date(Date.UTC(2026, 8, 1 + (i % 20), i % 24, 30)).toISOString(),
    });
  }
  return rows;
}

const flagsOf = (r) => [r.recon_amount_match, r.recon_points_match, r.recon_status_match];
const verdictOf = (r) => (flagsOf(r).includes(false) ? 'mismatch' : flagsOf(r).includes(true) ? 'match' : 'none');
const summarise = (rows, opts) => { const a = createReconAggregator(opts); rows.forEach((r) => a.add(r)); return a.finish(); };

describe('recon compare aggregator', () => {
  it('counts agree with a naive pass, per terminal and in total', () => {
    const rows = makeRows(5000);
    const m = summarise(rows, { limit: 100 });

    const naive = { match: 0, mismatch: 0, none: 0 };
    const byTerm = new Map();
    for (const r of rows) {
      const v = verdictOf(r);
      naive[v]++;
      const name = [r.payflow_terminal_name, r.recon_terminal_name].find((x) => x && x !== '-') || 'Unassigned';
      const t = byTerm.get(name) || { records: 0, mismatched: 0 };
      t.records++;
      if (v === 'mismatch') t.mismatched++;
      byTerm.set(name, t);
    }

    expect(m.total).toBe(5000);
    expect(m.matched).toBe(naive.match);
    expect(m.mismatched).toBe(naive.mismatch);
    expect(m.notCompared).toBe(naive.none);
    expect(m.terminals.reduce((s, t) => s + t.records, 0)).toBe(5000);
    for (const t of m.terminals) {
      expect(t.records).toBe(byTerm.get(t.name).records);
      expect(t.mismatched).toBe(byTerm.get(t.name).mismatched);
    }
    expect(m.kinds.reduce((s, k) => s + k.n, 0)).toBe(m.mismatched);
    expect(m.timeline.buckets.reduce((s, b) => s + b.matched + b.mismatched + b.none, 0)).toBe(5000);
    expect(m.statusMatrix.cells.flat().reduce((a, b) => a + b, 0)).toBe(5000);
  });

  it('keeps only the worst exceptions, most severe first, and counts the rest', () => {
    const rows = makeRows(5000, 3);
    const m = summarise(rows, { limit: 50 });

    expect(m.exceptions.length).toBe(50);
    expect(m.unlisted).toBe(m.mismatched - 50);
    for (let i = 1; i < m.exceptions.length; i++) {
      expect(m.exceptions[i - 1].variance).toBeGreaterThanOrEqual(m.exceptions[i].variance);
    }
    // Nothing left out is worse than the least severe one kept.
    const kept = new Set(m.exceptions.map((e) => e.row.id));
    const floor = m.exceptions[m.exceptions.length - 1].variance;
    for (const r of rows) {
      if (verdictOf(r) !== 'mismatch' || kept.has(r.id)) continue;
      const v = r.payflow_payment_type === 'Points + CARD' ? r.payflow_old_amount : r.payflow_new_amount;
      const variance = Math.abs(Math.round(v * 100) - Math.round(r.recon_new_amount * 100)) / 100;
      expect(variance).toBeLessThanOrEqual(floor);
    }
  });

  it('lists matched and not-compared records up to the limit and counts the rest', () => {
    const rows = makeRows(3000, 11);
    const m = summarise(rows, { othersLimit: 500 });
    expect(m.others.length).toBe(500);
    expect(m.othersUnlisted).toBe(m.matched + m.notCompared - 500);
    expect(m.others.every((o) => o.verdict === 'match' || o.verdict === 'none')).toBe(true);
    const all = summarise(rows);
    expect(all.others.length).toBe(all.matched + all.notCompared);
    expect(all.othersUnlisted).toBe(0);
  });

  it('value totals: net variance equals PayFlow-higher minus Recon-higher', () => {
    const m = summarise(makeRows(2000, 5));
    expect(Math.round((m.value.payflow - m.value.recon) * 100)).toBe(Math.round((m.value.payflowHigher.sum - m.value.reconHigher.sum) * 100));
  });

  it('status summary: counts and PayFlow amounts by terminal and status agree with a naive pass', () => {
    const rows = makeRows(4000, 13);
    const { statusSummary: ss } = summarise(rows);
    const nameOf = (r) => [r.payflow_terminal_name, r.recon_terminal_name].find((x) => x && x !== '-') || 'Unassigned';
    const statusOf = (r) => (r.payflow_status === '-' ? 'NO ORDER' : r.payflow_status);

    const naive = new Map();
    let totalCents = 0;
    for (const r of rows) {
      const k = `${nameOf(r)}|${statusOf(r)}`;
      const c = Math.round((Number(r.payflow_new_amount) || 0) * 100);
      const cell = naive.get(k) || { n: 0, c: 0 };
      cell.n++; cell.c += c;
      naive.set(k, cell);
      totalCents += c;
    }

    expect(ss.totals.count).toBe(4000);
    expect(Math.round(ss.totals.amount * 100)).toBe(totalCents);
    expect(ss.totals.cells.reduce((n, c) => n + c.count, 0)).toBe(4000);
    expect(ss.terminals.reduce((n, t) => n + t.count, 0)).toBe(4000);
    for (const t of ss.terminals) {
      expect(t.cells.reduce((n, c) => n + c.count, 0)).toBe(t.count);
      ss.statuses.forEach((st, i) => {
        const want = naive.get(`${t.name}|${st}`) || { n: 0, c: 0 };
        expect(t.cells[i].count).toBe(want.n);
        expect(Math.round(t.cells[i].amount * 100)).toBe(want.c);
      });
    }
    // Busiest terminal first; NO ORDER sits last.
    for (let i = 1; i < ss.terminals.length; i++) expect(ss.terminals[i - 1].count).toBeGreaterThanOrEqual(ss.terminals[i].count);
    expect(ss.statuses[ss.statuses.length - 1]).toBe('NO ORDER');
  });

  it('comparison: per-terminal PayFlow / Recon totals and differing checks agree with a naive pass and sum to the totals', () => {
    const rows = makeRows(4000, 21);
    const m = summarise(rows);
    const cents = (n) => Math.round(n * 100);
    const nameOf = (r) => [r.payflow_terminal_name, r.recon_terminal_name].find((x) => x && x !== '-') || 'Unassigned';
    const naive = new Map();
    for (const r of rows) {
      const t = naive.get(nameOf(r)) || { payflow: 0, recon: 0, amount: 0, status: 0 };
      const v = r.payflow_payment_type === 'Points + CARD' ? r.payflow_old_amount : r.payflow_new_amount;
      if (v != null && r.recon_new_amount != null) { t.payflow += cents(v); t.recon += cents(r.recon_new_amount); }
      if (r.recon_amount_match === false) t.amount++;
      if (r.recon_status_match === false) t.status++;
      naive.set(nameOf(r), t);
    }
    for (const t of m.terminals) {
      const want = naive.get(t.name);
      expect(cents(t.payflow)).toBe(want.payflow);
      expect(cents(t.recon)).toBe(want.recon);
      expect(t.byField.amount).toBe(want.amount);
      expect(t.byField.status).toBe(want.status);
    }
    expect(m.terminals.reduce((n, t) => n + t.byField.amount, 0)).toBe(m.byField.amount);
    expect(m.terminals.reduce((n, t) => n + t.byField.status, 0)).toBe(m.byField.status);
    expect(cents(m.terminals.reduce((n, t) => n + t.payflow, 0))).toBe(cents(m.value.payflow));
    expect(cents(m.terminals.reduce((n, t) => n + t.recon, 0))).toBe(cents(m.value.recon));
  });

  it('comparison by terminal and status: each side counted under its own status, every record counts, amounts add up what a side has', () => {
    // Some recon amounts are missing (a failed transaction often has none) and some orders have no amount.
    const rows = makeRows(4000, 33).map((r, i) => ({ ...r, recon_new_amount: i % 7 === 0 ? null : r.recon_new_amount, payflow_new_amount: i % 13 === 0 && r.payflow_status !== '-' ? null : r.payflow_new_amount, payflow_old_amount: i % 13 === 0 && r.payflow_status !== '-' ? null : r.payflow_old_amount }));
    const m = summarise(rows);
    const cents = (n) => Math.round(n * 100);
    const nameOf = (r) => [r.payflow_terminal_name, r.recon_terminal_name].find((x) => x && x !== '-') || 'Unassigned';
    const payflowSide = new Map();
    const reconSide = new Map();
    const bump = (map, k, amt) => { const c = map.get(k) || { n: 0, c: 0 }; c.n++; c.c += amt == null ? 0 : cents(amt); map.set(k, c); };
    const perTerminal = new Map();
    const noOrder = new Map();
    const noRecon = new Map();
    let withOrder = 0;
    let withRecon = 0;
    for (const r of rows) {
      const v = r.payflow_payment_type === 'Points + CARD' ? r.payflow_old_amount : r.payflow_new_amount;
      perTerminal.set(nameOf(r), (perTerminal.get(nameOf(r)) || 0) + 1);
      if (r.payflow_status === '-') noOrder.set(nameOf(r), (noOrder.get(nameOf(r)) || 0) + 1);
      else { withOrder++; bump(payflowSide, `${nameOf(r)}|${r.payflow_status}`, v); }
      if (r.recon_status === '-') noRecon.set(nameOf(r), (noRecon.get(nameOf(r)) || 0) + 1);
      else { withRecon++; bump(reconSide, `${nameOf(r)}|${r.recon_status}`, r.recon_new_amount); }
    }
    expect(noOrder.size).toBeGreaterThan(0);   // the data really has records with no order
    expect(rows.some((r) => r.recon_new_amount == null)).toBe(true);   // and records with no amount, which still count
    for (const g of m.statusCompare.groups) {
      for (const row of g.rows) {
        const v = payflowSide.get(`${g.name}|${row.status}`) || { n: 0, c: 0 };
        const rc = reconSide.get(`${g.name}|${row.status}`) || { n: 0, c: 0 };
        expect(row.payflow.count).toBe(v.n);
        expect(cents(row.payflow.amount)).toBe(v.c);
        expect(row.recon.count).toBe(rc.n);
        expect(cents(row.recon.amount)).toBe(rc.c);
      }
      expect(g.rows.reduce((n, r) => n + r.payflow.count, 0)).toBe(g.payflow.count);
      expect(g.rows.reduce((n, r) => n + r.recon.count, 0)).toBe(g.recon.count);
      const all = perTerminal.get(g.name);
      expect(all).toBe(m.statusSummary.terminals.find((t) => t.name === g.name).count);
      expect(g.payflow.count).toBe(all - (noOrder.get(g.name) || 0));
      expect(g.recon.count).toBe(all - (noRecon.get(g.name) || 0));
    }
    expect(m.statusCompare.totals.payflow.count).toBe(withOrder);
    expect(m.statusCompare.totals.recon.count).toBe(withRecon);
    // A record PayFlow holds as one status and Recon as another makes a status row's counts differ.
    expect(m.statusCompare.groups.some((g) => g.rows.some((r) => r.payflow.count !== r.recon.count))).toBe(true);
    for (let i = 1; i < m.statusCompare.groups.length; i++) {
      expect(m.statusCompare.groups[i - 1].payflow.count).toBeGreaterThanOrEqual(m.statusCompare.groups[i].payflow.count);
    }
  });

  it('status + payment type: each status split by payment type adds up to that status across all terminals', () => {
    const rows = makeRows(3000, 27).map((r, i) => ({ ...r, payflow_payment_type: r.payflow_status === '-' ? '-' : ['CARD', 'Points + CARD'][i % 2], recon_status: i % 11 === 0 ? '-' : r.recon_status }));
    const m = summarise(rows);
    const cents = (n) => Math.round(n * 100);
    const byStatus = new Map();
    for (const g of m.statusCompare.groups) for (const r of g.rows) {
      const c = byStatus.get(r.status) || { vn: 0, vc: 0, rn: 0, rc: 0, res: 0 };
      c.vn += r.payflow.count; c.vc += cents(r.payflow.amount); c.rn += r.recon.count; c.rc += cents(r.recon.amount);
      c.res += r.result.matched + r.result.attention + r.result.notCompared;
      byStatus.set(r.status, c);
    }
    expect(m.statusPaymentCompare.map((x) => x.status).sort()).toEqual([...byStatus.keys()].sort());
    for (const { status, payments } of m.statusPaymentCompare) {
      const want = byStatus.get(status);
      expect(payments.reduce((n, p) => n + p.payflow.count, 0)).toBe(want.vn);
      expect(payments.reduce((n, p) => n + cents(p.payflow.amount), 0)).toBe(want.vc);
      expect(payments.reduce((n, p) => n + p.recon.count, 0)).toBe(want.rn);
      expect(payments.reduce((n, p) => n + cents(p.recon.amount), 0)).toBe(want.rc);
      expect(payments.reduce((n, p) => n + p.result.matched + p.result.attention + p.result.notCompared, 0)).toBe(want.res);
    }
  });

  it('terminal + status + payment type: each terminal status split by payment type adds up to that status row', () => {
    const rows = makeRows(3000, 29).map((r, i) => ({ ...r, payflow_payment_type: r.payflow_status === '-' ? '-' : ['CARD', 'Points + CARD', ''][i % 3], recon_status: i % 11 === 0 ? '-' : r.recon_status }));
    const m = summarise(rows);
    const cents = (n) => Math.round(n * 100);
    for (const g of m.statusCompare.groups) {
      for (const row of g.rows) {
        expect(row.payments.length).toBeGreaterThan(0);
        expect(row.payments.reduce((n, p) => n + p.payflow.count, 0)).toBe(row.payflow.count);
        expect(row.payments.reduce((n, p) => n + p.recon.count, 0)).toBe(row.recon.count);
        expect(row.payments.reduce((n, p) => n + cents(p.payflow.amount), 0)).toBe(cents(row.payflow.amount));
        expect(row.payments.reduce((n, p) => n + cents(p.recon.amount), 0)).toBe(cents(row.recon.amount));
        expect(row.payments.reduce((n, p) => n + p.result.matched + p.result.attention + p.result.notCompared, 0)).toBe(row.result.matched + row.result.attention + row.result.notCompared);
      }
    }
  });

  it('comparison points: PayFlow and Recon points sum per terminal and per status, over the points payments that have that side', () => {
    // makeRows has no points; give some records points on one or both sides.
    const rows = makeRows(3000, 17).map((r, i) => ({
      ...r,
      payflow_points: i % 4 === 0 ? 100 + (i % 50) + 0.25 : null,
      recon_points: i % 4 === 0 || i % 7 === 0 ? 100 + (i % 50) + 0.25 : null,
    }));
    const m = summarise(rows);
    const cents = (n) => Math.round(n * 100);
    const nameOf = (r) => [r.payflow_terminal_name, r.recon_terminal_name].find((x) => x && x !== '-') || 'Unassigned';
    const naive = new Map();
    let vTotal = 0;
    let rTotal = 0;
    for (const r of rows) {
      const t = naive.get(nameOf(r)) || { v: 0, r: 0 };
      // Points count only for points payments with an order (the recon file carries points on CARD payments too, which are ignored),
      // and recon points also need a recon status.
      const pointsPay = r.payflow_status !== '-' && r.payflow_payment_type === 'Points + CARD';
      const vp = pointsPay ? cents(r.payflow_points || 0) : 0;
      const rp = pointsPay && r.recon_status !== '-' ? cents(r.recon_points || 0) : 0;
      t.v += vp;
      t.r += rp;
      naive.set(nameOf(r), t);
      vTotal += vp;
      rTotal += rp;
    }
    expect(vTotal).not.toBe(rTotal);   // the data really does disagree on points
    for (const t of m.terminals) {
      expect(cents(t.payflowPoints)).toBe(naive.get(t.name).v);
      expect(cents(t.reconPoints)).toBe(naive.get(t.name).r);
    }
    for (const g of m.statusCompare.groups) {
      expect(cents(g.rows.reduce((n, x) => n + x.payflow.points, 0))).toBe(cents(g.payflow.points));
      expect(cents(g.rows.reduce((n, x) => n + x.recon.points, 0))).toBe(cents(g.recon.points));
      const term = m.terminals.find((t) => t.name === g.name);
      expect(cents(g.payflow.points)).toBe(cents(term.payflowPoints));
      expect(cents(g.recon.points)).toBe(cents(term.reconPoints));
    }
    expect(cents(m.statusCompare.totals.payflow.points)).toBe(vTotal);
    expect(cents(m.statusCompare.totals.recon.points)).toBe(rTotal);
  });

  it('comparison match result: every record counted under its PayFlow status, status rows add up to the terminal and the total', () => {
    const rows = makeRows(4000, 41);
    const m = summarise(rows);
    const nameOf = (r) => [r.payflow_terminal_name, r.recon_terminal_name].find((x) => x && x !== '-') || 'Unassigned';
    const naive = new Map();
    for (const r of rows) {
      const k = `${nameOf(r)}|${r.payflow_status === '-' ? 'NO ORDER' : r.payflow_status}`;
      const c = naive.get(k) || { matched: 0, attention: 0, notCompared: 0 };
      const v = verdictOf(r);
      if (v === 'match') c.matched++;
      else if (v === 'mismatch') c.attention++;
      else c.notCompared++;
      naive.set(k, c);
    }
    for (const g of m.statusCompare.groups) {
      for (const row of g.rows) {
        const want = naive.get(`${g.name}|${row.status}`) || { matched: 0, attention: 0, notCompared: 0 };
        // Recon-only statuses (no record has them as its PayFlow status) carry no result.
        expect(row.result.matched).toBe(want.matched);
        expect(row.result.attention).toBe(want.attention);
        expect(row.result.notCompared).toBe(want.notCompared);
        // Matched + attention + uncompared are the records under that PayFlow status; "NO ORDER" has no PayFlow transactions.
        expect(row.result.matched + row.result.attention + row.result.notCompared).toBe(row.status === 'NO ORDER' ? want.matched + want.attention + want.notCompared : row.payflow.count);
      }
      expect(g.rows.reduce((n, r) => n + r.result.matched, 0)).toBe(g.result.matched);
      expect(g.rows.reduce((n, r) => n + r.result.attention, 0)).toBe(g.result.attention);
      const term = m.terminals.find((t) => t.name === g.name);
      expect(g.result.matched).toBe(term.matched);
      expect(g.result.attention).toBe(term.mismatched);
    }
    expect(m.statusCompare.totals.result.matched).toBe(m.matched);
    expect(m.statusCompare.totals.result.attention).toBe(m.mismatched);
    expect(m.statusCompare.totals.result.notCompared).toBe(m.notCompared);
    expect(m.statusCompare.totals.result.matched + m.statusCompare.totals.result.attention + m.statusCompare.totals.result.notCompared).toBe(m.total);
  });

  it('status summary recon side: each terminal and status counted from the recon status and recon amount, ties to the totals', () => {
    const rows = makeRows(4000, 55);
    const { statusSummary: ss } = summarise(rows);
    const cents = (n) => Math.round(n * 100);
    const nameOf = (r) => [r.payflow_terminal_name, r.recon_terminal_name].find((x) => x && x !== '-') || 'Unassigned';
    const naive = new Map();
    let totalCents = 0;
    for (const r of rows) {
      const k = `${nameOf(r)}|${r.recon_status === '-' ? 'NO RECON' : r.recon_status}`;
      const c = naive.get(k) || { n: 0, c: 0 };
      c.n++; c.c += cents(r.recon_new_amount || 0);
      naive.set(k, c);
      totalCents += cents(r.recon_new_amount || 0);
    }
    for (const t of ss.terminals) {
      expect(t.recon.cells.reduce((n, c) => n + c.count, 0)).toBe(t.recon.count);
      ss.statuses.forEach((st, i) => {
        const want = naive.get(`${t.name}|${st}`) || { n: 0, c: 0 };
        expect(t.recon.cells[i].count).toBe(want.n);
        expect(cents(t.recon.cells[i].amount)).toBe(want.c);
      });
    }
    expect(ss.totals.recon.count).toBe(4000);
    expect(cents(ss.totals.recon.amount)).toBe(totalCents);
    expect(ss.totals.recon.cells.reduce((n, c) => n + c.count, 0)).toBe(4000);
    expect(ss.terminals.reduce((n, t) => n + t.recon.count, 0)).toBe(4000);
    // PayFlow and Recon rows share one set of status columns.
    expect(ss.terminals.every((t) => t.cells.length === ss.statuses.length && t.recon.cells.length === ss.statuses.length)).toBe(true);
  });

  it('status summary keeps every status up to fourteen columns', () => {
    const rows = makeRows(900, 2).map((r, i) => ({ ...r, payflow_status: `ST${i % 12}`, recon_status: `ST${i % 12}` }));
    const { statusSummary: ss } = summarise(rows);
    expect(ss.statuses.length).toBe(12);
    expect(ss.statuses).not.toContain('OTHER');
    expect(ss.totals.cells.reduce((n, c) => n + c.count, 0)).toBe(900);
  });

  it('status summary folds the rarest statuses into OTHER beyond fourteen, but never CAPTURED', () => {
    // 20 statuses; CAPTURED is the rarest of all.
    const rows = makeRows(2000, 4).map((r, i) => ({ ...r, payflow_status: i % 100 === 0 ? 'CAPTURED' : `ST${i % 19}` }));
    const { statusSummary: ss } = summarise(rows);
    expect(ss.statuses.length).toBe(14);
    expect(ss.statuses[ss.statuses.length - 1]).toBe('OTHER');
    expect(ss.statuses).toContain('CAPTURED');
    expect(ss.totals.cells.reduce((n, c) => n + c.count, 0)).toBe(2000);
    expect(ss.totals.cells[ss.statuses.indexOf('CAPTURED')].count).toBe(20);
  });

  it('renders every terminal across continuation pages instead of folding them', async () => {
    const rows = makeRows(4000, 8).map((r, i) => ({ ...r, payflow_terminal_name: `Terminal ${i % 60}` }));
    const buf = await generateReconCompareReportPdfBuffer(rows, { fromDate: '2026-09-01', toDate: '2026-09-20' });
    const pages = (buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
    expect(pages).toBeGreaterThan(1);
    expect(pages).toBeLessThan(80);   // 60 terminals across four tables, the grouped one with a row per status
  });

  it('handles an empty report', () => {
    const m = summarise([]);
    expect(m.total).toBe(0);
    expect(m.timeline).toBeNull();
    expect(m.exceptions).toEqual([]);
    expect(m.statusSummary.terminals).toEqual([]);
    expect(m.statusSummary.totals.count).toBe(0);
  });
});

describe('recon compare PDF', () => {
  it('renders a PDF from rows in memory (scheduler path)', async () => {
    const buf = await generateReconCompareReportPdfBuffer(makeRows(300), { fromDate: '2026-09-01', toDate: '2026-09-20' });
    expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('renders an empty report', async () => {
    const buf = await generateReconCompareReportPdfBuffer([], { fromDate: '2026-09-01', toDate: '2026-09-01' });
    expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('streams rows and caps the page count regardless of row count', async () => {
    const rows = makeRows(30000, 9);
    const { buffer, stats } = await generateReconCompareReportPdfFromStream(async (onRow) => { rows.forEach(onRow); });
    expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
    expect(stats.rows).toBe(30000);
    expect(stats.listed).toBeLessThanOrEqual(2000);
    expect(stats.othersListed).toBeLessThanOrEqual(20000);
    expect(stats.pages).toBeLessThan(900);
  }, 60000);

  it('refuses a third concurrent report with BUSY', async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const slow = () => generateReconCompareReportPdfFromStream(async () => { await gate; });
    const a = slow();
    const b = slow();
    await expect(generateReconCompareReportPdfFromStream(async () => {})).rejects.toMatchObject({ code: 'BUSY' });
    release();
    await Promise.all([a, b]);
  });
});
