import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

import {
  ApiResponse,
  CaptureMode,
  Currency,
  Merchant,
  MerchantSettings,
  RoutingStrategy,
  RoutingWeights,
  SelectOption,
  UpdateMerchantRequest,
  UpdateMerchantSettingsRequest,
} from '../shared/models';
import { ApiService } from '../shared/services';
import { fromMinorUnits, toMinorUnits } from '../shared/utils';

export interface ProfileFormValue {
  name: string;
  contactEmail: string;
  legalName: string;
  website: string;
  businessType: string;
}

export interface PaymentConfigFormValue {
  defaultCurrency: Currency;
  captureMode: CaptureMode;
  routing: {
    defaultStrategy: RoutingStrategy;
    weights: RoutingWeights;
    enabledGateways: string[];
    fallbackEnabled: boolean;
    maxAttempts: number;
  };
  /** Major units as typed. */
  limits: { minAmount: string; maxAmount: string };
  /** Percent with 2 decimals ("0.25") and major units. Admin only. */
  pricing: { platformFeePercent: string; platformFeeFixed: string };
}

export const CAPTURE_MODE_OPTIONS: SelectOption<CaptureMode>[] = [
  {
    value: 'auto',
    label: 'Automatic capture',
    description: 'Authorize and capture in one step',
  },
  {
    value: 'manual',
    label: 'Manual capture',
    description: 'Authorize now, capture later from the panel or the API',
  },
];

export const MAX_ATTEMPT_OPTIONS: SelectOption<number>[] = [
  { value: 1, label: '1 attempt (no fallback)' },
  { value: 2, label: 'Up to 2 attempts' },
  { value: 3, label: 'Up to 3 attempts' },
];

/** Merchant profile and payment configuration (CONTRACT 13.2). */
@Injectable({ providedIn: 'root' })
export class SettingsService {
  private readonly api = inject(ApiService);

  /** Merchant with its `settings` (one call). */
  getMerchant(id: string): Observable<ApiResponse<Merchant>> {
    return this.api.get<Merchant>(`merchants/${id}`);
  }

  updateProfile(id: string, body: UpdateMerchantRequest): Observable<ApiResponse<Merchant>> {
    return this.api.patch<Merchant>(`merchants/${id}`, body, { skipErrorToast: true });
  }

  updateSettings(
    id: string,
    body: UpdateMerchantSettingsRequest,
  ): Observable<ApiResponse<MerchantSettings>> {
    return this.api.patch<MerchantSettings>(`merchants/${id}/settings`, body, {
      skipErrorToast: true,
    });
  }

  toProfileForm(merchant: Merchant): ProfileFormValue {
    return {
      name: merchant.name,
      contactEmail: merchant.contactEmail,
      legalName: merchant.legalName ?? '',
      website: merchant.website ?? '',
      businessType: merchant.businessType ?? '',
    };
  }

  buildProfileUpdate(value: ProfileFormValue): UpdateMerchantRequest {
    const optional = (text: string): string | null => text.trim() || null;
    return {
      name: value.name.trim(),
      contactEmail: value.contactEmail.trim(),
      legalName: optional(value.legalName),
      website: optional(value.website),
      businessType: optional(value.businessType),
    };
  }

  toPaymentForm(settings: MerchantSettings): PaymentConfigFormValue {
    return {
      defaultCurrency: settings.defaultCurrency,
      captureMode: settings.captureMode,
      routing: {
        defaultStrategy: settings.routing.defaultStrategy,
        weights: { ...settings.routing.weights },
        enabledGateways: [...settings.routing.enabledGateways],
        fallbackEnabled: settings.routing.fallbackEnabled,
        maxAttempts: settings.routing.maxAttempts,
      },
      limits: {
        minAmount: fromMinorUnits(settings.limits.minAmount),
        maxAmount: fromMinorUnits(settings.limits.maxAmount),
      },
      pricing: {
        platformFeePercent: fromMinorUnits(settings.pricing.platformFeeBps),
        platformFeeFixed: fromMinorUnits(settings.pricing.platformFeeFixed),
      },
    };
  }

  /** `pricing` is sent only by a platform admin (the API refuses it from anybody else). */
  buildSettingsUpdate(
    value: PaymentConfigFormValue,
    includePricing: boolean,
  ): UpdateMerchantSettingsRequest {
    const weights = value.routing.weights;
    const body: UpdateMerchantSettingsRequest = {
      defaultCurrency: value.defaultCurrency,
      captureMode: value.captureMode,
      routing: {
        defaultStrategy: value.routing.defaultStrategy,
        weights: {
          successRate: Math.round(Number(weights.successRate) || 0),
          cost: Math.round(Number(weights.cost) || 0),
          latency: Math.round(Number(weights.latency) || 0),
          priority: Math.round(Number(weights.priority) || 0),
        },
        enabledGateways: [...value.routing.enabledGateways],
        fallbackEnabled: value.routing.fallbackEnabled,
        maxAttempts: Number(value.routing.maxAttempts),
      },
      limits: {
        minAmount: toMinorUnits(value.limits.minAmount) ?? 0,
        maxAmount: toMinorUnits(value.limits.maxAmount) ?? 0,
      },
    };
    if (includePricing) {
      body.pricing = {
        platformFeeBps: toMinorUnits(value.pricing.platformFeePercent) ?? 0,
        platformFeeFixed: toMinorUnits(value.pricing.platformFeeFixed || '0') ?? 0,
      };
    }
    return body;
  }
}
