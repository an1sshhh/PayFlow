import { ChangeDetectorRef, Component, DestroyRef, DoCheck, ElementRef, HostListener, Injector, OnInit, afterNextRender, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { merge } from 'rxjs';
import { environment } from '../../../../environments/environment';
import { ApiService } from '../../../shared/services/api.service';
import {
  type ConfirmationConfig, PfAlertComponent, PfBadgeComponent, PfButtonComponent, PfConfirmationDialogComponent, PfTabsComponent,
} from '../../../ui';
import { AcquirerMerchantComponent } from './components/acquirer-merchant/acquirer-merchant.component';
import { BankServiceComponent } from './components/bank-service/bank-service.component';
import { BasicMerchantComponent } from './components/basic-merchant/basic-merchant.component';
import { McpAccessComponent } from './components/mcp-access/mcp-access.component';
import { OtherSettingsComponent } from './components/other-settings/other-settings.component';
import { SmartRoutingRuleComponent } from './components/smart-routing-rule/smart-routing-rule.component';
import { TdrSettingComponent } from './components/tdr-setting/tdr-setting.component';
import { TerminalsComponent } from './components/terminals/terminals.component';
import { TokenConfigComponent } from './components/token-config/token-config.component';
import { VelocityMonitoringComponent } from './components/velocity-monitoring/velocity-monitoring.component';
import { WebhookComponent } from './components/webhook/webhook.component';
import { MerchantEdits, SaveProblem, SectionEdits } from './merchant-edits';
import { MerchantBasics, currencyWords, initials, statusOf, timeZoneWords } from './merchant-facts';
import { OverviewComponent } from './overview/overview.component';
import { AREAS, OpenPlace, Place, SectionId, findPlace, parsePlace, placeName } from './places';

/**
 * One merchant: who it is, six areas, and one save bar for whatever is not saved yet.
 *
 * The sections of the open place are on the page, together with sections that hold unsaved changes. Those stay
 * alive out of sight, so moving around never loses an edit. Everything else loads fresh when it is opened.
 */
@Component({
  selector: 'app-edit-merchant',
  imports: [
    RouterLink, PfAlertComponent, PfBadgeComponent, PfButtonComponent, PfConfirmationDialogComponent, PfTabsComponent,
    OverviewComponent, AcquirerMerchantComponent, BankServiceComponent, BasicMerchantComponent, McpAccessComponent,
    OtherSettingsComponent, SmartRoutingRuleComponent, TdrSettingComponent, TerminalsComponent, TokenConfigComponent,
    VelocityMonitoringComponent, WebhookComponent,
  ],
  providers: [MerchantEdits],
  templateUrl: './edit-merchant.component.html',
  styleUrl: './edit-merchant.component.scss',
})
export class EditMerchantComponent implements OnInit, DoCheck {
  private readonly api = inject(ApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly edits = inject(MerchantEdits);

  protected readonly areas = AREAS;
  protected readonly placeName = placeName;

  merchantId = '';
  open: OpenPlace = findPlace(null, null);
  /** Sections on the page. Changes only when a place is opened, so a message of a section out of sight is not cut off. */
  mounted = new Set<SectionId>();

  // Header
  protected readonly merchant = signal<MerchantBasics | null>(null);
  protected readonly merchantFailed = signal(false);
  protected readonly logo = signal('');

  // Save bar
  /** Places with unsaved changes. */
  changedPlaces: Place[] = [];
  /** Places with unsaved changes that are not on screen. */
  protected changedElsewhere: Place[] = [];
  /** Sections on screen that could not be loaded. */
  protected notLoaded: SectionEdits[] = [];
  protected problem: { place: Place; message: string } | null = null;
  private saving: SectionEdits | null = null;
  private queue: SectionEdits[] = [];

  // Leaving
  protected asking = false;
  protected readonly leaveConfig: ConfirmationConfig = {
    title: 'Leave without saving?',
    message: 'Your unsaved changes to this merchant will be lost.',
    confirmText: 'Leave',
    cancelText: 'Stay',
    type: 'warning',
  };
  private answer?: (leave: boolean) => void;

  get isSaving(): boolean {
    return this.saving !== null;
  }

  ngOnInit(): void {
    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(params => {
      const id = params.get('id') ?? '';
      if (id === this.merchantId) return;
      this.merchantId = id;
      this.merchant.set(null);
      this.loadMerchant();
    });
    this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(query => this.show(query.get('area'), query.get('tab')));
    // Answers are decrypted outside Angular's zone, so the page has to be told that something changed.
    merge(this.edits.saved$, this.edits.failed$, this.edits.loaded$).pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => this.cdr.markForCheck());
    this.edits.saved$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(section => this.onSaved(section));
    this.edits.failed$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(problem => this.onFailed(problem));
    this.edits.loaded$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(section => this.onLoaded(section));
  }

  /** The sections change their values themselves, so what is unsaved is worked out on every check. */
  ngDoCheck(): void {
    this.changedPlaces = [...new Set(this.edits.changed.flatMap(section => section.places))];
    this.changedElsewhere = this.changedPlaces.filter(place => place !== this.open.place);
    this.notLoaded = [...this.edits.sections].filter(section => section.loadFailed && this.isOpen(section.id)
      // The lists load on their own and say so themselves; only the limits come with this section.
      && !(section.id === 'velocity' && this.open.place === 'safety/lists'));
  }

  // ---- Places --------------------------------------------------------------

  private show(area: string | null, tab: string | null): void {
    this.open = findPlace(area, tab);
    this.mounted = new Set([...(this.open.tab?.sections ?? []), ...this.edits.changed.map(section => section.id)]);
    this.scrollToOpenArea();
  }

  protected isOpen(section: SectionId): boolean {
    return this.open.tab?.sections.includes(section) ?? false;
  }

  /** Hidden while another place is open, and while there is nothing true to show. */
  protected isHidden(section: SectionId): boolean {
    return !this.isOpen(section) || this.notLoaded.some(failed => failed.id === section && !failed.ready);
  }

  goTo(place: Place): Promise<boolean> {
    const { area, tab } = parsePlace(place);
    return this.router.navigate([], { relativeTo: this.route, queryParams: { area: area.id, tab: tab?.id } });
  }

  protected openTab(index: number): void {
    const tab = this.open.area.tabs[index];
    if (tab !== this.open.tab) void this.goTo(`${this.open.area.id}/${tab.id}`);
  }

  /** On a phone the row of areas scrolls. */
  private scrollToOpenArea(): void {
    afterNextRender(() => {
      const link = this.host.nativeElement.querySelector<HTMLElement>('.areas [aria-current]');
      const row = link?.parentElement;
      if (link && row) row.scrollLeft = link.offsetLeft - (row.clientWidth - link.offsetWidth) / 2;
    }, { injector: this.injector });
  }

  // ---- Header --------------------------------------------------------------

  private loadMerchant(): void {
    const id = this.merchantId;
    if (!id) return;
    this.merchantFailed.set(false);
    this.api.get<{ merchantdata?: MerchantBasics }>(`/merchant/basic/byid/${id}`).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: res => {
        if (id !== this.merchantId) return;
        const merchant = res?.data?.merchantdata;
        if (merchant) this.merchant.set(merchant);
        else this.merchantFailed.set(true);
        this.logo.set(merchant ? `${environment.apiUrl}/merchant/assets/image/merchant/${id}?v=${Date.now()}` : '');
      },
      error: () => this.merchantFailed.set(true),
    });
  }

  protected readonly initials = initials;
  protected readonly statusOf = statusOf;

  protected factsOf(merchant: MerchantBasics): string {
    return [merchant.mid && `MID ${merchant.mid}`, currencyWords(merchant.basecurrency), timeZoneWords(merchant.timezone)]
      .filter(Boolean).join(', ');
  }

  // ---- Save, one section after the other -------------------------------------

  save(): void {
    if (this.isSaving) return;
    this.problem = null;
    const here = (section: SectionEdits) => Number(section.places.includes(this.open.place));
    this.queue = this.edits.changed.sort((a, b) => here(b) - here(a));
    this.saveNext();
  }

  private saveNext(): void {
    let next = this.queue.shift();
    while (next && !next.changed) next = this.queue.shift();
    this.saving = next ?? null;
    if (!next) return;
    // Values from before something else was stored must not be sent back over it.
    if (next.loading || next.loadFailed) {
      this.queue.unshift(next);
      this.waitingFor = next;
      if (!next.loading) next.reload();
      return;
    }
    next.save();
  }

  /** The other sections hold parts of the same stored merchant. They load it again and keep their own changes. */
  private onSaved(section: SectionEdits): void {
    if (section === this.saving) {
      this.saving = this.queue[0] ?? null;
      this.waitingFor = this.saving;
    }
    if (section.id === 'basic') this.loadMerchant();
    for (const other of this.edits.sections) if (other !== section) other.reload();
  }

  /** The next section to save is loading first, so that it does not send values from before the last save. */
  private waitingFor: SectionEdits | null = null;

  private onLoaded(section: SectionEdits): void {
    if (section !== this.waitingFor) return;
    this.waitingFor = null;
    // After the section has finished what it does with the answer.
    queueMicrotask(() => {
      if (section.loadFailed) this.onFailed({ section, message: 'The stored values could not be loaded. Try again.' });
      else this.saveNext();
      this.cdr.markForCheck();
    });
  }

  private onFailed({ section, message, field }: SaveProblem): void {
    this.queue = [];
    this.saving = null;
    this.waitingFor = null;
    this.problem = { place: field ?? section.places[0] ?? this.open.place, message };
    if (field) void this.showField(field);
  }

  /** Opens the place of a wrong field and puts the cursor in it. */
  private async showField(place: Place): Promise<void> {
    if (place !== this.open.place) await this.goTo(place);
    afterNextRender(() => {
      const wrong = [...this.host.nativeElement.querySelectorAll<HTMLElement>('.content [aria-invalid="true"]')];
      wrong.find(field => field.getClientRects().length)?.focus();
    }, { injector: this.injector });
  }

  protected discard(): void {
    this.problem = null;
    for (const section of this.edits.changed) section.discard();
  }

  protected reload(): void {
    for (const section of this.notLoaded) section.reload();
  }

  // ---- Leaving ---------------------------------------------------------------

  /** Asked by the route guard. */
  canLeave(): boolean | Promise<boolean> {
    if (!this.edits.changed.length) return true;
    this.answer?.(false);
    this.asking = true;
    return new Promise(resolve => (this.answer = resolve));
  }

  protected leave(yes: boolean): void {
    this.asking = false;
    this.answer?.(yes);
    this.answer = undefined;
  }

  @HostListener('window:beforeunload', ['$event'])
  protected onUnload(event: BeforeUnloadEvent): void {
    if (this.edits.changed.length) event.preventDefault();
  }
}
