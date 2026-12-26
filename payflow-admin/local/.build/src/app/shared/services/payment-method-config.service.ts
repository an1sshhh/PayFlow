import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, BehaviorSubject } from 'rxjs';
import { map, tap } from 'rxjs/operators';
import { EntityConfig } from '../components/common-edit/common-edit.component';

interface Country {
  name: string;
  dial_code: string;
  code: string;
}

interface CountryOption {
  id: string;
  itemName: string;
}

interface PaymentMethodConfig {
  entityType: string;
  imagePreviewSize: string;
  codeLabel: string;
  nameLabel: string;
  codePlaceholder: string;
  namePlaceholder: string;
  imageLabel: string;
}

interface BinFieldConfig {
  key: string;
  label: string;
  type: string;
  placeholder: string;
  required: boolean;
  validation: {
    minLength: number;
    maxLength: number;
    pattern: string;
  };
  errorMessages: {
    required: string;
    minLength: string;
    maxLength: string;
    pattern: string;
  };
}

@Injectable({
  providedIn: 'root'
})
export class PaymentMethodConfigService {
  private countries: CountryOption[] = [];
  private readonly countriesLoaded$ = new BehaviorSubject<boolean>(false);

  // Common status options used across all payment methods
  private readonly STATUS_OPTIONS = [
    { id: true, itemName: 'Active' },
    { id: false, itemName: 'Inactive' }
  ];

  // Fallback countries if loading fails
  private readonly FALLBACK_COUNTRIES: CountryOption[] = [
    { id: 'US', itemName: 'United States' },
    { id: 'IN', itemName: 'India' },
    { id: 'UK', itemName: 'United Kingdom' },
    { id: 'CA', itemName: 'Canada' },
    { id: 'AU', itemName: 'Australia' },
    { id: 'DE', itemName: 'Germany' },
    { id: 'FR', itemName: 'France' },
    { id: 'SG', itemName: 'Singapore' },
    { id: 'JP', itemName: 'Japan' },
    { id: 'BR', itemName: 'Brazil' }
  ];

  // Payment method configurations
  private readonly PAYMENT_CONFIGS: Record<string, PaymentMethodConfig> = {
    banks: {
      entityType: 'banks',
      imagePreviewSize: '200x100px',
      codeLabel: 'Bank Code',
      nameLabel: 'Bank Name',
      codePlaceholder: 'Enter bank code',
      namePlaceholder: 'Enter bank name',
      imageLabel: 'Bank Logo'
    },
    cards: {
      entityType: 'cards',
      imagePreviewSize: '200x120px',
      codeLabel: 'Card Code',
      nameLabel: 'Card Name',
      codePlaceholder: 'Enter card code',
      namePlaceholder: 'Enter card name',
      imageLabel: 'Card Logo'
    },
    upi: {
      entityType: 'upi',
      imagePreviewSize: '150x150px',
      codeLabel: 'UPI Code',
      nameLabel: 'UPI Provider Name',
      codePlaceholder: 'Enter UPI code',
      namePlaceholder: 'Enter UPI provider name',
      imageLabel: 'UPI Logo'
    },
    wallets: {
      entityType: 'wallets',
      imagePreviewSize: '150x150px',
      codeLabel: 'Wallet Code',
      nameLabel: 'Wallet Name',
      codePlaceholder: 'Enter wallet code',
      namePlaceholder: 'Enter wallet name',
      imageLabel: 'Wallet Logo'
    }
  };

  constructor(private readonly http: HttpClient) {
    this.loadCountries();
  }

  private loadCountries(): void {
    this.http.get<Country[]>('/assets/json/countries.json')
      .pipe(
        map(countries => countries.map(country => ({
          id: country.code,
          itemName: country.name
        }))),
        tap(countries => {
          this.countries = countries;
          this.countriesLoaded$.next(true);
        })
      )
      .subscribe({
        error: (error) => {
          console.error('Error loading countries:', error);
          this.countries = [...this.FALLBACK_COUNTRIES];
          this.countriesLoaded$.next(true);
        }
      });
  }

  getCountries(): CountryOption[] {
    return [...this.countries];
  }

  getCountriesAsync(): Observable<CountryOption[]> {
    return this.countriesLoaded$.pipe(
      map(loaded => loaded ? this.countries : [])
    );
  }

  /**
   * Create standard payment method configuration (Banks, Cards, UPI, Wallets)
   */
  private createStandardPaymentConfig(config: PaymentMethodConfig): EntityConfig {
    return {
      entityType: config.entityType,
      imagePreviewSize: config.imagePreviewSize,
      fields: [
        {
          key: 'code',
          label: config.codeLabel,
          type: 'text',
          placeholder: config.codePlaceholder,
          required: true
        },
        {
          key: 'name',
          label: config.nameLabel,
          type: 'text',
          placeholder: config.namePlaceholder,
          required: true
        },
        {
          key: 'image',
          label: config.imageLabel,
          type: 'image'
        },
        {
          key: 'status',
          label: 'Status',
          type: 'select',
          required: true,
          options: this.STATUS_OPTIONS
        }
      ]
    };
  }

  /**
   * Create BIN field configuration with validation
   */
  private createBinField(key: string, label: string, placeholder: string): BinFieldConfig {
    return {
      key,
      label,
      type: 'text',
      placeholder,
      required: true,
      validation: {
        minLength: 6,
        maxLength: 8,
        pattern: '^[0-9]+$'
      },
      errorMessages: {
        required: `${label} is required`,
        minLength: 'BIN must be at least 6 digits',
        maxLength: 'BIN cannot exceed 8 digits',
        pattern: 'BIN must contain only numbers'
      }
    };
  }

  // Banks configuration
  getBanksConfig(): EntityConfig {
    return this.createStandardPaymentConfig(this.PAYMENT_CONFIGS['banks']);
  }

  // Credit Cards configuration
  getCardsConfig(): EntityConfig {
    return this.createStandardPaymentConfig(this.PAYMENT_CONFIGS['cards']);
  }

  // UPI configuration
  getUpiConfig(): EntityConfig {
    return this.createStandardPaymentConfig(this.PAYMENT_CONFIGS['upi']);
  }

  // Wallets configuration
  getWalletsConfig(): EntityConfig {
    return this.createStandardPaymentConfig(this.PAYMENT_CONFIGS['wallets']);
  }

  // BIN Numbers configuration
  getBinNumbersConfig(): EntityConfig {
    return {
      entityType: 'binsmapping',
      fields: [
        {
          key: 'country',
          label: 'Country',
          type: 'select',
          placeholder: 'Select country',
          required: true,
          options: this.getCountries()
        },
        this.createBinField('bin_from', 'BIN From', 'Enter starting BIN (6-8 digits)') as never,
        this.createBinField('bin_to', 'BIN To', 'Enter ending BIN (6-8 digits)') as never,
        {
          key: 'bank',
          label: 'Bank',
          type: 'text',
          placeholder: 'Enter bank code',
          required: true,
          errorMessages: {
            required: 'Bank is required'
          }
        },
        {
          key: 'type',
          label: 'Card Type',
          type: 'text',
          placeholder: 'Enter card type',
          required: true,
          errorMessages: {
            required: 'Card type is required'
          }
        },
        {
          key: 'status',
          label: 'Status',
          type: 'select',
          required: true,
          defaultValue: true,
          options: this.STATUS_OPTIONS,
          errorMessages: {
            required: 'Status selection is required'
          }
        }
      ]
    };
  }

  // Generic method to get config by type
  getConfigByType(type: string): EntityConfig {
    const configMap: Record<string, () => EntityConfig> = {
      'banks': () => this.getBanksConfig(),
      'cards': () => this.getCardsConfig(),
      'credit-card': () => this.getCardsConfig(),
      'upi': () => this.getUpiConfig(),
      'wallets': () => this.getWalletsConfig(),
      'binsmapping': () => this.getBinNumbersConfig(),
      'bin_numbers': () => this.getBinNumbersConfig(),
      'bin-numbers': () => this.getBinNumbersConfig()
    };

    const lowerType = type.toLowerCase();
    const configGetter = configMap[lowerType];

    if (configGetter) {
      return configGetter();
    }

    // Default configuration for unknown types
    return {
      entityType: type,
      fields: [
        {
          key: 'code',
          label: 'Code',
          type: 'text',
          required: true
        },
        {
          key: 'name',
          label: 'Name',
          type: 'text',
          required: true
        },
        {
          key: 'status',
          label: 'Status',
          type: 'select',
          required: true,
          options: this.STATUS_OPTIONS
        }
      ]
    };
  }
}
