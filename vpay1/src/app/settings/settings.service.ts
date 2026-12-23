import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

import {
  ApiResponse,
  ApiValidationIssue,
  CaptureMode,
  Currency,
  Merchant,
  MerchantSettings,
  SelectOption,
  UpdateMerchantRequest,
  UpdateMerchantSettingsRequest,
} from '../shared/models';
import { ApiError, ApiService } from '../shared/services';
import { fromMinorUnits, toMinorUnits } from '../shared/utils';

/** Toasts of the single-form pages (same wording as the reference panel's configuration pages). */
export const SETTINGS_MESSAGES = {
  saved: 'Configuration saved successfully',
  saveFailed: 'Failed to save configuration',
} as const;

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
  /** Routing is manual (rules, then the acquirer priority): only the fallback is set here. */
  routing: {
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

  /** Toast text of a failed save: the API message when it explains more than the default. */
  saveErrorMessage(error: ApiError): string {
    return error.message && !error.isNetwork ? error.message : SETTINGS_MESSAGES.saveFailed;
  }

  /** The form shows pricing as a percentage: map the API field onto that control. */
  mapSettingsIssues(issues: readonly ApiValidationIssue[]): ApiValidationIssue[] {
    return issues.map((issue) => ({
      ...issue,
      path: issue.path === 'pricing.platformFeeBps' ? 'pricing.platformFeePercent' : issue.path,
    }));
  }

  /** Merchant with its `settings` (one call). The page shows a failure in its own banner. */
  getMerchant(id: string): Observable<ApiResponse<Merchant>> {
    return this.api.get<Merchant>(`merchants/${id}`, null, { skipErrorToast: true });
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
    const body: UpdateMerchantSettingsRequest = {
      defaultCurrency: value.defaultCurrency,
      captureMode: value.captureMode,
      routing: {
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
