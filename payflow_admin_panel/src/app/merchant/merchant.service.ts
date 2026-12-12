import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

import { PfListItem } from '../shared/components';
import {
  ApiResponse,
  CreateMerchantRequest,
  Merchant,
  MerchantListQuery,
  MerchantStatus,
  ROUTING_STRATEGY_LABELS,
  UpdateMerchantStatusRequest,
} from '../shared/models';
import { ApiService } from '../shared/services';
import { compact, formatBps, gatewayLabel } from '../shared/utils';

/** Values of the "new merchant" form. */
export interface MerchantFormValue {
  name: string;
  contactEmail: string;
  legalName: string;
  website: string;
  businessType: string;
  createOwner: boolean;
  ownerName: string;
  ownerEmail: string;
  ownerPassword: string;
}

/** Merchants on the platform (CONTRACT 13.2, admin only). */
@Injectable({ providedIn: 'root' })
export class MerchantService {
  private readonly api = inject(ApiService);

  /** Lists every merchant, whatever merchant the admin has selected in the top bar. */
  list(query: MerchantListQuery): Observable<ApiResponse<Merchant[]>> {
    return this.api.get<Merchant[]>('merchants', query, { skipMerchantScope: true });
  }

  get(id: string): Observable<ApiResponse<Merchant>> {
    return this.api.get<Merchant>(`merchants/${id}`, null, { skipMerchantScope: true });
  }

  create(body: CreateMerchantRequest): Observable<ApiResponse<Merchant>> {
    return this.api.post<Merchant>('merchants', body, {
      skipMerchantScope: true,
      skipErrorToast: true,
    });
  }

  setStatus(id: string, status: MerchantStatus, reason?: string): Observable<ApiResponse<Merchant>> {
    const body: UpdateMerchantStatusRequest = { status, ...(reason ? { reason } : {}) };
    return this.api.patch<Merchant>(`merchants/${id}/status`, body, { skipMerchantScope: true });
  }

  buildCreateRequest(value: MerchantFormValue): CreateMerchantRequest {
    const body: CreateMerchantRequest = {
      name: value.name.trim(),
      contactEmail: value.contactEmail.trim(),
      ...compact({
        legalName: value.legalName.trim(),
        website: value.website.trim(),
        businessType: value.businessType.trim(),
      }),
    };
    if (value.createOwner) {
      body.owner = {
        name: value.ownerName.trim(),
        email: value.ownerEmail.trim(),
        password: value.ownerPassword,
      };
    }
    return body;
  }

  profileItems(merchant: Merchant): PfListItem[] {
    return [
      { label: 'Merchant id', value: merchant.id, type: 'code', copyable: true },
      { label: 'Status', value: merchant.status, type: 'badge', badgeDomain: 'merchant' },
      { label: 'Slug', value: merchant.slug, type: 'code' },
      { label: 'Contact email', value: merchant.contactEmail },
      { label: 'Legal name', value: merchant.legalName },
      { label: 'Business type', value: merchant.businessType },
      { label: 'Website', value: merchant.website, fullWidth: true },
      { label: 'Created', value: merchant.createdAt, type: 'date' },
      { label: 'Updated', value: merchant.updatedAt, type: 'date' },
    ];
  }

  settingsItems(merchant: Merchant): PfListItem[] {
    const settings = merchant.settings;
    if (!settings) {
      return [];
    }
    const gateways = settings.routing.enabledGateways;
    return [
      { label: 'Default currency', value: settings.defaultCurrency },
      { label: 'Capture mode', value: settings.captureMode === 'auto' ? 'Automatic' : 'Manual' },
      {
        label: 'Default strategy',
        value: ROUTING_STRATEGY_LABELS[settings.routing.defaultStrategy],
      },
      {
        label: 'Enabled gateways',
        value: gateways.length ? gateways.map(gatewayLabel).join(', ') : 'All gateways',
      },
      {
        label: 'Fallback',
        value: settings.routing.fallbackEnabled
          ? `Up to ${settings.routing.maxAttempts} attempts`
          : 'Off',
      },
      {
        label: 'Platform fee',
        value: formatBps(settings.pricing.platformFeeBps),
        hint: settings.pricing.platformFeeFixed
          ? `plus ${settings.pricing.platformFeeFixed} minor units per payment`
          : null,
      },
      { label: 'Minimum amount', value: settings.limits.minAmount, type: 'money', currency: settings.defaultCurrency },
      { label: 'Maximum amount', value: settings.limits.maxAmount, type: 'money', currency: settings.defaultCurrency },
    ];
  }
}
