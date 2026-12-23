import { DEFAULT_LANGUAGE, DEFAULT_TIME_ZONE } from './profile.options';

/**
 * Profile data beyond the PayFlow user (customer info with avatar, account information). Their
 * endpoints are planned; the tabs show `<pf-api-pending-banner />` until the API serves them.
 */

/** Customer info of the Personal Information tab. */
export interface ProfileDetails {
  companyName: string;
  contactPhone: string;
  companySite: string;
  /** Avatar as a data URL (`data:image/png;base64,...`), or null. */
  avatar: string | null;
}

export const EMPTY_PROFILE_DETAILS: ProfileDetails = {
  companyName: '',
  contactPhone: '',
  companySite: '',
  avatar: null,
};

/** Body of the planned `POST user_management/save_profile`. */
export interface SaveProfileDetailsBody {
  company_name: string;
  contact_phone: string;
  company_site: string;
  /** Base64 without the data URL prefix; '' keeps no avatar. */
  avatar: string;
  avatar_content_type: string | null;
}

/** Communication preferences kept as loaded (no editor in the panel). */
export interface CommunicationPreferences {
  email: boolean;
  sms: boolean;
  phone: boolean;
}

/** Account Information tab. */
export interface AccountInformation {
  username: string;
  language: string;
  timeZone: string;
  communication: CommunicationPreferences;
}

/** Body of the planned `POST user_management/save`. */
export type SaveAccountInformationBody = AccountInformation;

export const AVATAR_TYPES: readonly string[] = ['image/png', 'image/jpeg'];
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;

/** 10 digits (the reference Contact Phone rule). */
export const CONTACT_PHONE_PATTERN = /^\d{10}$/;

function text(record: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string') {
      return value;
    }
  }
  return '';
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Avatar from `{ data, contentType }` (base64) or a ready data URL. */
function readAvatar(value: unknown): string | null {
  if (typeof value === 'string') {
    return value.startsWith('data:image/') ? value : null;
  }
  const avatar = asRecord(value);
  const data = avatar['data'];
  const type = avatar['contentType'];
  if (typeof data === 'string' && data && typeof type === 'string' && AVATAR_TYPES.includes(type)) {
    return `data:${type};base64,${data}`;
  }
  return null;
}

/** Planned `GET user_management/get_profile` payload -> customer info. */
export function readProfileDetails(data: unknown): ProfileDetails {
  const record = asRecord(data);
  return {
    companyName: text(record, 'companyName', 'company_name'),
    contactPhone: text(record, 'contactPhone', 'contact_phone', 'phone_no'),
    companySite: text(record, 'companySite', 'company_site'),
    avatar: readAvatar(record['avatar']),
  };
}

/** Planned `GET user_management/get_accountinfo` payload -> account information. */
export function readAccountInformation(data: unknown, fallbackName: string): AccountInformation {
  const record = asRecord(data);
  const communication = asRecord(record['communication']);
  return {
    username: text(record, 'username') || fallbackName,
    language: text(record, 'language') || DEFAULT_LANGUAGE,
    timeZone: text(record, 'timeZone') || DEFAULT_TIME_ZONE,
    communication: {
      email: communication['email'] === true,
      sms: communication['sms'] === true,
      phone: communication['phone'] === true,
    },
  };
}

/** Customer info -> save body (the avatar data URL is split into base64 and content type). */
export function buildSaveDetailsBody(details: ProfileDetails): SaveProfileDetailsBody {
  const match = details.avatar ? /^data:([^;]+);base64,(.*)$/.exec(details.avatar) : null;
  return {
    company_name: details.companyName.trim(),
    contact_phone: details.contactPhone.trim(),
    company_site: details.companySite.trim(),
    avatar: match ? match[2] : '',
    avatar_content_type: match ? match[1] : null,
  };
}
