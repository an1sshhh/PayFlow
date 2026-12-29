import { Component, DestroyRef, OnInit, computed, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { Observable, catchError, forkJoin, map, of, throwError } from 'rxjs';
import { ApiService } from '../../../../shared/services/api.service';
import { PfBadgeComponent, PfIconComponent } from '../../../../ui';
import { isRuleStatusActive } from '../components/smart-routing-rule/components/edit-smart-routing-rule/edit-smart-routing-rule.component';
import { MerchantBasics, hasNoLimits, listed, money, statusOf } from '../merchant-facts';
import { Place } from '../places';

/** `null` while it loads, 'failed' when it could not be loaded. */
type Answer<T> = T | null | 'failed';

/** Part of a sentence. Bold parts are the figures. */
type Part = string | { bold: string };

interface Topic {
  title: string;
  text: Part[];
  state: 'loading' | 'failed' | 'ready';
  /** A short amber word beside the title. */
  flag?: string;
  link: string;
  place: Place;
}

interface Step {
  text: string;
  state: 'loading' | 'failed' | 'done' | 'open';
}

/* eslint-disable @typescript-eslint/no-explicit-any -- the API has no types */
interface Limits {
  is_active?: boolean;
  velocity_mapping?: Record<string, any>;
  per_transaction_limits?: Record<string, any>;
}

const RULE_LISTS = [
  'whitelistipaddress', 'restrictissuercountry', 'restrictbinrange', 'restrictcard', 'restrictusercountry', 'restrictemail',
  'restrictmobilenumber', 'restrictdomain', 'restrictupi', 'allowed_currencies',
];

const PERIODS: [string, string][] = [
  ['daily_transaction_limit', 'Daily'], ['weekly_transaction_limit', 'Weekly'], ['monthly_transaction_limit', 'Monthly'],
  ['quarterly_transaction_limit', 'Quarterly'], ['half_yearly_transaction_limit', 'Half-yearly'], ['yearly_transaction_limit', 'Yearly'],
];

const isOn = (value: unknown): boolean => value === true || value === 'true';

/** The ways to pay, with their switch, in the order of the Payment methods page. */
function methodsOf(data: any): { name: string; on: boolean }[] {
  const s = data?.services ?? {};
  const service = (name: string, key: string) => (s[key] ? [{ name, on: isOn(s[key].selected) }] : []);
  return [
    ...service('credit cards', 'creditcards'), ...service('debit cards', 'debitcards'), ...service('UPI', 'upis'),
    { name: 'QR code', on: isOn(data?.is_qr_code) },
    ...service('wallets', 'wallets'), ...service('net banking', 'banks'),
    { name: 'bank transfer', on: isOn(data?.is_bank_transfer) }, { name: 'subscriptions', on: isOn(data?.is_subscription) },
    { name: 'saved cards', on: isOn(data?.card_tokenization) },
  ];
}

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** What is set for this merchant, in plain words. Every line says only what the stored data says. */
@Component({
  selector: 'app-merchant-overview',
  imports: [RouterLink, PfBadgeComponent, PfIconComponent],
  templateUrl: './overview.component.html',
  styleUrl: './overview.component.scss',
})
export class OverviewComponent implements OnInit {
  private readonly api = inject(ApiService);
  private readonly destroyRef = inject(DestroyRef);

  readonly merchantId = input.required<string>();
  /** Loaded by the page for its header. */
  readonly merchant = input<MerchantBasics | null>(null);
  readonly merchantFailed = input(false);

  private readonly services = signal<Answer<any>>(null);
  private readonly acquirers = signal<Answer<any[]>>(null);
  private readonly record = signal<Answer<any>>(null);
  private readonly others = signal<Answer<any>>(null);
  private readonly limits = signal<Answer<Limits | undefined>>(null);
  private readonly lists = signal<Answer<number>>(null);
  private readonly terminals = signal<Answer<{ names: string[]; total: number }>>(null);

  ngOnInit(): void {
    const id = this.merchantId();
    this.load(this.services, this.api.get<any>(`/merchant/services/byid/${id}`), res => res?.data?.merchantdata);
    this.load(this.acquirers, this.api.get<any>(`/merchant/acquirer/byid/${id}`), res => res?.data && (res.data.acquirers ?? []));
    this.load(this.record, this.api.post<any>('/base/filter', { model: 'merchant', pagesize: 1, page: 1, filters: { _id: id } }),
      res => (res?.data ?? res)?.items?.[0]);
    this.load(this.others, this.api.get<any>(`/merchant/others/byid/${id}`), res => res?.data);
    // No stored limits is an answer too.
    this.load(this.limits, this.api.get<any>(`/merchant-transaction-limit/by-merchant/${id}`).pipe(
      catchError(error => (hasNoLimits(error) ? of({ status: true } as any) : throwError(() => error)))), (res: any) => (res?.status ? res.data ?? {} : undefined));
    this.load(this.terminals, this.api.get<any>(`/merchant/terminals/byid/${id}?page=1&pagesize=3`), (res: any) => Array.isArray(res?.data)
      ? { names: res.data.map((t: any) => t.name).filter(Boolean), total: res.pagination?.totalItems ?? res.data.length } : undefined);
    this.load(this.lists, forkJoin([
      this.api.post<any>('/restrict/getMerchantCount', { id }),
      this.api.get<any>(`/api/merchant-card-scheme-config/${id}`),
      this.api.get<any>(`/merchant/terminals/refund-block/byid/${id}?page=1&pagesize=1`),
    ]), ([rules, schemes, refunds]) => {
      if (!rules?.data) return undefined;
      const schemeCount = (schemes?.data?.allowed_schemes?.length ?? 0) + (schemes?.data?.blocked_schemes?.length ?? 0);
      return [...RULE_LISTS.map(list => rules.data[list] ?? 0), schemeCount, (refunds as any)?.data?.blocked_count ?? 0].filter(n => n > 0).length;
    });
  }

  private load<R, T>(into: { set(value: Answer<T>): void }, request: Observable<R>, read: (res: R) => T | undefined): void {
    request.pipe(map(read), takeUntilDestroyed(this.destroyRef)).subscribe({
      next: value => into.set(value === undefined || value === null ? 'failed' : value),
      error: () => into.set('failed'),
    });
  }

  private topic<T>(title: string, link: string, place: Place, answer: Answer<T>, say: (data: T) => { text: Part[]; flag?: string }): Topic {
    if (answer === null) return { title, link, place, state: 'loading', text: [] };
    if (answer === 'failed') return { title, link, place, state: 'failed', text: [] };
    return { title, link, place, state: 'ready', ...say(answer as T) };
  }

  private readonly currency = computed(() => this.merchant()?.basecurrency);

  protected readonly topics = computed<Topic[]>(() => [
    this.topic('Payment methods', 'Choose methods', 'payments/methods', this.services(), data => {
      if (!data.allow_payin) return { text: ['Pay-in is off, so no methods are offered.'], flag: 'Off' };
      const all = methodsOf(data), on = all.filter(m => m.on).map(m => m.name);
      return { text: on.length ? [{ bold: `${on.length} of ${all.length}` }, ` ${on.length === 1 ? 'is' : 'are'} on: ${listed(on)}.`] : ['None are on.'], flag: on.length ? undefined : 'Not set' };
    }),
    this.topic('Acquirers', 'Manage acquirers', 'payments/acquirers', this.acquirers(), all => {
      if (!all.length) return { text: ['No acquirer is set for this merchant.'], flag: 'Not set' };
      const active = all.filter(a => a?.status === true).sort((a, b) => (Number(a.proprity) || 0) - (Number(b.proprity) || 0));
      if (!active.length) return { text: [{ bold: 'None' }, ` of ${all.length} active.`], flag: 'Off' };
      return {
        text: [{ bold: `${active.length} of ${all.length}` }, ` ${active.length === 1 ? 'is' : 'are'} active.`,
          active[0].identifier ? ` ${active[0].identifier} comes first, unless a routing rule says otherwise.` : ''],
      };
    }),
    this.topic('Routing rules', 'See rules', 'payments/routing', this.record(), data => {
      const rules: any[] = data.rules ?? [], active = rules.filter(rule => isRuleStatusActive(rule.status)).length, rest = rules.length - active;
      if (!rules.length) return { text: ['No rules.'] };
      return { text: [{ bold: `${active} active` }, rest ? `, ${rest} suspended.` : '.'] };
    }),
    this.topic('Credit card fee', 'See all fees', 'fees/payment', this.services(), data => ({ text: this.cardFee(data.services?.creditcards) })),
    this.topic('Spending limits', 'Change limits', 'safety/limits', this.limits(), data => this.limitText(data ?? {})),
    this.topic('Block and allow lists', 'See lists', 'safety/lists', this.lists(), filled => ({
      text: filled ? [{ bold: `${filled} of ${RULE_LISTS.length + 2}` }, ` lists ${filled === 1 ? 'has' : 'have'} entries.`] : ['All lists are empty.'],
    })),
    this.topic('Terminals', 'Manage terminals', 'payments/terminals', this.terminals(), ({ names, total }) => {
      if (!total) return { text: ['No terminals.'] };
      const more = total - names.length;
      return { text: [{ bold: String(total) }, `: ${listed([...names, ...(more > 0 ? [`${more} more`] : [])])}.`] };
    }),
    this.topic('Refunds', 'Change', 'fees/refunds', this.others(), data => {
      // As on the Refunds page: refunds are allowed unless switched off, manual refunds only when switched on.
      const allowed = data.allow_refund === undefined || data.allow_refund === null || isOn(data.allow_refund);
      const manual = isOn(data.allow_merchant_refund);
      if (allowed) return { text: [manual ? 'Allowed, and manual refunds are on.' : 'Allowed. Manual refunds are off.'] };
      return { text: [manual ? 'Not allowed, but manual refunds are on.' : 'Not allowed.'], flag: 'Off' };
    }),
    this.topic('Webhooks', 'See webhooks', 'developers/webhooks', this.record(), data => {
      const urls = Array.isArray(data.webhook) ? data.webhook.filter((w: any) => w?.url).length : 0;
      return urls
        ? { text: ['Payment updates go to ', { bold: count(urls, 'address', 'addresses') }, '.'] }
        : { text: ['No address is set, so PayFlow sends this merchant no payment updates.'], flag: 'Not set' };
    }),
  ]);

  /** Above `above` the second fee applies, up to and including it the first. The fixed fee is added to every payment. */
  private cardFee(fee: any): Part[] {
    if (!fee) return ['Credit cards are not set up.'];
    const say = (amount: unknown, type: any) => ((type?.id ?? type) === 'percent' ? `${Number(amount) || 0}%` : money(amount, this.currency()));
    const low = say(fee.belowcharge, fee.belowtype), high = say(fee.abovecharge, fee.abovetype), at = Number(fee.above) || 0;
    const fixed = Number(fee.fixedfees) || 0;
    return [
      { bold: high },
      ...(at > 0 && low !== high ? [` above ${money(at, this.currency())}, `, { bold: low }, ' up to that'] : [' on each payment']),
      fixed ? `, plus ${money(fixed, this.currency())} each time.` : '.',
    ];
  }

  private limitText(data: Limits): { text: Part[]; flag?: string } {
    const amount = (limit: any) => Number(limit?.limit) || 0;
    const periods = PERIODS.map(([key, name]) => ({ name, limit: amount(data.velocity_mapping?.[key]) })).filter(p => p.limit > 0);
    const methods = Object.values(data.per_transaction_limits ?? {}).filter(limit => amount(limit) > 0).length;
    if (!periods.length && !methods) return { text: ['No limits are set.'] };
    if (data.is_active === false) return { text: ['Limits are set but switched off.'], flag: 'Off' };
    const text: Part[] = periods.length ? [`${periods[0].name} limit `, { bold: money(periods[0].limit, this.currency()) }] : [];
    const rest = [
      ...(periods.length > 1 ? [`${count(periods.length - 1, 'longer period')}`] : []),
      ...(methods ? [`single payments of ${count(methods, 'method')}`] : []),
    ];
    if (rest.length) text.push(`${periods.length ? ', and limits' : 'Limits'} for ${listed(rest)}`);
    return { text: [...text, '.'] };
  }

  private step<T>(name: string, answer: Answer<T>, say: (data: T) => { done: boolean; text: string }): Step {
    if (answer === null) return { text: name, state: 'loading' };
    if (answer === 'failed') return { text: `${name} not loaded`, state: 'failed' };
    const { done, text } = say(answer as T);
    return { text, state: done ? 'done' : 'open' };
  }

  /** The basics that are there or missing. It does not say that payments will work. */
  protected readonly steps = computed<Step[]>(() => {
    const merchant: Answer<MerchantBasics> = this.merchant() ?? (this.merchantFailed() ? 'failed' : null);
    return [
      this.step('Status', merchant, m => ({ done: m.status === 'A', text: statusOf(m.status).text })),
      this.step('Pay-in', merchant, m => (m.allow_payin ? { done: true, text: 'Pay-in on' } : { done: false, text: 'Pay-in off' })),
      this.step('Payment methods', this.services(), data => (methodsOf(data).some(m => m.on)
        ? { done: true, text: 'Payment methods' } : { done: false, text: 'No payment method on' })),
      this.step('Acquirers', this.acquirers(), all => (all.some(a => a?.status === true)
        ? { done: true, text: 'Acquirer' } : { done: false, text: 'No active acquirer' })),
      this.step('Fees', this.services(), data => (this.hasFee(data.services) ? { done: true, text: 'Fees' } : { done: false, text: 'No fees yet' })),
      this.step('Webhook', this.record(), data => (Array.isArray(data.webhook) && data.webhook.some((w: any) => w?.url)
        ? { done: true, text: 'Webhook' } : { done: false, text: 'No webhook yet' })),
    ];
  });

  private hasFee(services: any): boolean {
    const set = (fee: any) => ['fixedfees', 'percentfees', 'abovecharge', 'belowcharge'].some(key => Number(fee?.[key]) > 0);
    const s = services ?? {};
    return [s.creditcards, s.debitcards, s.upis, ...Object.values(s.wallets?.methods ?? {}), ...Object.values(s.banks?.methods ?? {})].some(set);
  }

  protected linkTo(place: Place): { area: string; tab: string } {
    const [area, tab] = place.split('/');
    return { area, tab };
  }
  protected isBold(part: Part): part is { bold: string } {
    return typeof part !== 'string';
  }
}
