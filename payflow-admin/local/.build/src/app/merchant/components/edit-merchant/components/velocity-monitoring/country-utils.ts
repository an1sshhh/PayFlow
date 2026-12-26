import * as CountryListJson from "../../../../../../assets/json/countries.json";

export interface CountryOption {
  id: string;
  itemName: string;
}

interface RawCountry {
  name?: string;
  code?: string;
  dial_code?: string;
}

/**
 * Country dropdown options loaded from the shared countries.json asset.
 * `id` is the ISO 3166-1 alpha-2 code (e.g. "IN"), `itemName` is the full name (e.g. "India").
 */
// The bundler exposes JSON namespace imports as { default: <content> }; tsc types them as the content
// itself, so cast through unknown to align with the runtime shape (same pattern as the existing add-rule).
const rawCountries = CountryListJson as unknown as { default: RawCountry[] };

export const countryOptions: CountryOption[] = rawCountries.default.map((country) => ({
  id: country.code || "",
  itemName: country.name || "",
}));

/**
 * Country dropdown options for mobile number country select.
 * Shows country name with dial code (e.g. "India (+91)") and a flag image.
 */
export const phoneCountryOptions = rawCountries.default.map((country) => ({
  id: country.code || "",
  itemName: country.dial_code
    ? `${country.name || ""} (${country.dial_code})`
    : country.name || "",
  image: country.code
    ? `https://flagcdn.com/20x15/${country.code.toLowerCase()}.png`
    : undefined,
  dialCode: country.dial_code || "",
}));

/**
 * Find the country option matching a stored value.
 * Accepts both ISO codes ("IN") and legacy full names ("India").
 * Returns undefined when the value is not found.
 */
export function findCountry(value: string): CountryOption | undefined {
  if (!value) return undefined;
  const trimmed = value.trim().toLowerCase();
  return countryOptions.find(
    (c) =>
      String(c.id).toLowerCase() === trimmed ||
      String(c.itemName).toLowerCase() === trimmed
  );
}

/**
 * Resolve a stored country value to its ISO code (e.g. "IN").
 * Legacy full-name values (e.g. "India") are converted; unknown values are returned unchanged.
 */
export function countryToIso(value: string): string {
  return findCountry(value)?.id ?? value;
}

/**
 * Resolve a stored country value to its display name (e.g. "India").
 * Unknown values are returned unchanged.
 */
export function countryToName(value: string): string {
  return findCountry(value)?.itemName ?? value;
}

/**
 * Valid national (subscriber) number lengths per ISO 3166-1 alpha-2 country code.
 * Lengths are the digit count of the number WITHOUT the dial code / country code.
 * Values are based on ITU-T E.164 national significant number lengths for each country.
 *
 * A country may allow several valid lengths (e.g. landline vs mobile), so each entry
 * is a list of accepted lengths.
 */
export const phoneNumberLengths: Record<string, number[]> = {
  AF: [9], AX: [10], AL: [9], DZ: [9], AS: [7], AD: [6], AO: [9], AI: [7],
  AG: [7], AR: [10], AM: [8], AW: [7], AU: [9], AT: [10, 11], AZ: [9],
  BS: [7], BH: [8], BD: [10], BB: [7], BY: [9], BE: [9], BZ: [7], BJ: [8],
  BM: [7], BT: [8], BO: [8], BA: [8], BW: [8], BR: [10, 11], IO: [7],
  BN: [7], BG: [9], BF: [8], BI: [8], KH: [8, 9], CM: [9], CA: [10],
  CV: [7], KY: [7], CF: [8], TD: [8], CL: [9], CN: [11], CO: [10],
  KM: [7], CG: [9], CD: [9], CK: [5], CR: [8], CI: [10], HR: [9],
  CU: [8], CY: [8], CZ: [9], DK: [8], DJ: [8], DM: [7], DO: [10],
  EC: [9], EG: [10], SV: [8], GQ: [9], ER: [7], EE: [8], ET: [9],
  FK: [5], FO: [6], FJ: [7], FI: [9, 10], FR: [9], GF: [9], PF: [6],
  GA: [7], GM: [7], GE: [9], DE: [10, 11], GH: [9], GI: [8], GR: [10],
  GL: [6], GD: [7], GP: [9], GU: [7], GT: [8], GG: [10], GN: [9],
  GW: [7], GY: [7], HT: [8], VA: [10], HN: [8], HK: [8], HU: [9],
  IS: [7], IN: [10], ID: [10, 11, 12], IR: [10], IQ: [10], IE: [9],
  IM: [10], IL: [9], IT: [9, 10], JM: [7], JP: [10], JE: [10], JO: [9],
  KZ: [10], KE: [9], KI: [5], KP: [10], KR: [9, 10], KW: [8], KG: [9],
  LA: [8, 9], LV: [8], LB: [7, 8], LS: [8], LR: [8], LY: [9], LI: [7],
  LT: [8], LU: [9], MO: [8], MK: [8], MG: [9], MW: [9], MY: [9, 10],
  MV: [7], ML: [8], MT: [8], MH: [7], MQ: [9], MR: [8], MU: [8],
  YT: [9], MX: [10], FM: [7], MD: [8], MC: [8], MN: [8], ME: [8],
  MS: [7], MA: [9], MZ: [9], MM: [8, 9, 10], NA: [9], NR: [7], NP: [10],
  NL: [9], NC: [6], NZ: [8, 9], NI: [8], NE: [8], NG: [10], NU: [4],
  NF: [6], MP: [7], NO: [8], OM: [8], PK: [10], PW: [7], PS: [9],
  PA: [8], PG: [8], PY: [9], PE: [9], PH: [10], PL: [9], PT: [9],
  PR: [10], QA: [8], RO: [9], RU: [10], RW: [9], BL: [9], SH: [4],
  KN: [7], LC: [7], MF: [9], PM: [6], VC: [7], WS: [7], SM: [10],
  ST: [7], SA: [9], SN: [9], RS: [8, 9], SC: [7], SL: [8], SG: [8],
  SK: [9], SI: [8], SB: [7], SO: [8], ZA: [9], SS: [9], ES: [9],
  LK: [9], SD: [9], SR: [7], SJ: [8], SZ: [8], SE: [7, 8, 9], CH: [9],
  SY: [9], TW: [9], TJ: [9], TZ: [9], TH: [9], TL: [7, 8], TG: [8],
  TK: [4], TO: [7], TT: [7], TN: [8], TR: [10], TM: [8], TC: [7],
  TV: [5], UG: [9], UA: [9], AE: [9], GB: [10], US: [10], UY: [8],
  UZ: [9], VU: [7], VE: [10], VN: [9, 10], VG: [7], VI: [7], WF: [6],
  YE: [9], ZM: [9], ZW: [9],
};

/**
 * Minimum and maximum national number lengths allowed for countries not present
 * in {@link phoneNumberLengths}. Based on the ITU-T E.164 recommendation, a national
 * significant number is between 4 and 15 digits. Used so unmapped countries are not
 * over-rejected while still catching obviously invalid lengths.
 */
export const DEFAULT_PHONE_MIN_LENGTH = 4;
export const DEFAULT_PHONE_MAX_LENGTH = 15;

/**
 * Validate a national mobile number's length against the selected country code.
 *
 * @param isoCode ISO 3166-1 alpha-2 country code (e.g. "IN").
 * @param nationalNumber The subscriber number WITHOUT the dial code (digits only).
 * @returns An empty string when valid, otherwise a human-readable error message.
 */
export function validatePhoneNumberLength(
  isoCode: string,
  nationalNumber: string
): string {
  const digits = String(nationalNumber || "").replace(/\D/g, "");
  if (!digits) return "";

  const allowedLengths = phoneNumberLengths[String(isoCode || "").toUpperCase()];

  if (allowedLengths && allowedLengths.length) {
    if (!allowedLengths.includes(digits.length)) {
      const expected =
        allowedLengths.length === 1
          ? `${allowedLengths[0]} digits`
          : `${allowedLengths.slice(0, -1).join(", ")} or ${allowedLengths[allowedLengths.length - 1]} digits`;
      return `Mobile number must be ${expected} for the selected country.`;
    }
    return "";
  }

  // Fallback for unmapped countries — enforce the E.164 national number bounds.
  if (digits.length < DEFAULT_PHONE_MIN_LENGTH || digits.length > DEFAULT_PHONE_MAX_LENGTH) {
    return `Mobile number must be between ${DEFAULT_PHONE_MIN_LENGTH} and ${DEFAULT_PHONE_MAX_LENGTH} digits.`;
  }

  return "";
}
