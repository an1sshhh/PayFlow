import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';

import { ApiResponse } from '../shared/models';
import { ApiService } from '../shared/services/api.service';
import { PanelConfigValue, PanelSiteConfig } from './panel-config.models';

/** Planned endpoints: the page renders its own errors (API pending banner, toasts). */
const QUIET = { skipErrorToast: true } as const;

const INFO_ENDPOINT = 'base/site/config/info';
const SAVE_ENDPOINT = 'base/site/config';

/** Image files the panel accepts for the logo and the favicon. */
export const PANEL_IMAGE_ACCEPT = '.png,.jpeg,.jpg';
export const PANEL_IMAGE_HINT = 'PNG, JPG or JPEG, up to 10 MB';
export const PANEL_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const VALID_TYPES = ['image/jpeg', 'image/jpg', 'image/png'];
const VALID_EXTENSIONS = ['jpg', 'jpeg', 'png'];

/** Rejects the characters the panel blocks in free text: { } [ ]. */
export const NO_BRACES_PATTERN = /^[^{}[\]]*$/;
export const NO_BRACES_MESSAGE = 'The characters { } [ ] are not allowed';

export const PANEL_CONFIG_MESSAGES = {
  saved: 'Configuration saved successfully',
  saveFailed: 'Failed to save configuration',
  nameRequired: 'Application name is required',
  descriptionRequired: 'Description is required',
  invalidImage: 'Please select a valid image file (JPG, JPEG, PNG)',
  imageTooLarge: 'The image must be 10 MB or smaller',
} as const;

/** Null when the file may be uploaded, otherwise the reason it may not. */
export function imageFileProblem(file: File): string | null {
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (!VALID_TYPES.includes(file.type) || !VALID_EXTENSIONS.includes(extension)) {
    return PANEL_CONFIG_MESSAGES.invalidImage;
  }
  if (file.size > PANEL_IMAGE_MAX_BYTES) {
    return PANEL_CONFIG_MESSAGES.imageTooLarge;
  }
  return null;
}

function text(record: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string') {
      return value;
    }
  }
  return '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The config arrives either in the envelope's `data` or as the bare record. */
export function readSiteConfig(response: unknown): PanelSiteConfig {
  const source = isRecord(response) && isRecord(response['data']) ? response['data'] : response;
  if (!isRecord(source)) {
    return { name: '', desc: '' };
  }
  return {
    name: text(source, 'name', 'applicationName'),
    desc: text(source, 'desc', 'description'),
  };
}

/** Multipart body of a save: `name`, `desc`, and the images that were picked (`logo`, `fevicon`). */
export function buildSaveBody(value: PanelConfigValue, logo: File | null, favicon: File | null): FormData {
  const body = new FormData();
  body.append('name', value.applicationName.trim());
  body.append('desc', value.description.trim());
  if (logo) {
    body.append('logo', logo);
  }
  if (favicon) {
    // The API reads the favicon under this field name.
    body.append('fevicon', favicon);
  }
  return body;
}

@Injectable({ providedIn: 'root' })
export class PanelConfigService {
  private readonly api = inject(ApiService);

  load(): Observable<PanelSiteConfig> {
    return this.api
      .get<PanelSiteConfig | null>(INFO_ENDPOINT, null, QUIET)
      .pipe(map((response: ApiResponse<PanelSiteConfig | null>) => readSiteConfig(response)));
  }

  save(body: FormData): Observable<ApiResponse<unknown>> {
    return this.api.post<unknown>(SAVE_ENDPOINT, body, QUIET);
  }
}
