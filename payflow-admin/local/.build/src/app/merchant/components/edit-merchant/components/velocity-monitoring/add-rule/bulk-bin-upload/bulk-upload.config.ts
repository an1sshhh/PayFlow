/**
 * Configuration registry for the generic Velocity & Monitoring bulk upload.
 *
 * Each rule type declares its own CSV template, per-row validation, row
 * transform, duplicate-detection key and submission mode so the shared
 * `BulkUploadComponent` stays completely generic.
 *
 * Submission modes:
 *  - 'binConfig'  : posts parsed rows straight to the dedicated BIN bulk API
 *                   (`/bin-config/bulk-create`). Used by `restrictbinrange` —
 *                   behaviour is identical to the original bulk-bin-upload
 *                   component (including legacy binlist / mapping sync).
 *  - 'monitoring' : merges parsed rows into the merchant's `monitoring` /
 *                   `payout_monitoring` array and persists via the same
 *                   `/base/create` call the manual add-rule flow uses, so the
 *                   existing business logic is untouched.
 *  - 'cardScheme' : merges parsed rows into the merchant's card scheme allow /
 *                   block lists (scheme names resolved against the global
 *                   card schema registry) and persists via
 *                   `/api/merchant-card-scheme-config/upsert` — the same call
 *                   the manual card-scheme add flow uses.
 */

export interface BulkUploadReferenceColumn {
  header: string;
  format: string;
  example: string;
  required?: boolean;
}

export interface BulkUploadResultColumn {
  /** Property on the transformed item. */
  key: string;
  /** Column header in the results CSV. */
  label: string;
  /** Optional cell formatter (e.g. status normalisation). */
  format?: (value: any) => string;
}

export interface BulkUploadConfig {
  ruleType: string;
  title: string;
  /** Singular noun used in success messages, e.g. "BIN", "IP address". */
  itemLabel: string;
  /** Plural of itemLabel when irregular (defaults to itemLabel + "s"). */
  itemLabelPlural?: string;
  /** Label of the primary upload button. */
  uploadButtonLabel: string;
  templateFilePrefix: string;
  resultsFilePrefix: string;
  templateHeaders: string[];
  requiredHeaders: string[];
  sampleData: string[][];
  referenceColumns: BulkUploadReferenceColumn[];
  resultColumns: BulkUploadResultColumn[];
  /** Field on the transformed item used for duplicate detection. */
  valueKey: string;
  mode: "binConfig" | "monitoring" | "cardScheme";
  /** Direct bulk API endpoint + payload key used when mode === "binConfig". */
  apiEndpoint?: string;
  payloadKey?: string;
  validateRow: (
    row: Record<string, string>,
    rowNumber: number
  ) => { valid: boolean; error?: string };
  transformRow: (row: Record<string, string>) => any;
}

const IPV4_REGEX =
  /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

function ipToNumber(ip: string): number {
  return ip.split(".").reduce((acc, octet) => (acc << 8) + Number(octet), 0) >>> 0;
}

/** Normalise a status cell to the storage value, e.g. "active" → "Active". */
function normalizeLabel(status: string): string {
  const value = String(status || "").trim();
  if (!value) return value;
  return value.charAt(0).toUpperCase() + value.slice(1).toLowerCase();
}

/** Bin-range status formatter used in the results CSV. */
function formatBinStatus(value: any): string {
  if (value === true) return "Allow";
  if (value === false) return "Block";
  if (value === "inactive") return "Inactive";
  return String(value);
}

// ─── restrictbinrange (reference implementation, unchanged) ────────────────

const binRangeConfig: BulkUploadConfig = {
  ruleType: "restrictbinrange",
  title: "Manage Bin Range",
  itemLabel: "BIN",
  uploadButtonLabel: "Upload BINs",
  templateFilePrefix: "bulk-bin-template",
  resultsFilePrefix: "bulk-bin-upload-results",
  templateHeaders: [
    "From Card",
    "To Card",
    "Status",
    "Card Type",
    "Scheme",
    "Type",
    "Description",
  ],
  requiredHeaders: ["From Card", "To Card", "Status"],
  sampleData: [
    ["123456", "123500", "Allow", "POINT", "Visa", "Credit", "Allowed BIN range"],
  ],
  referenceColumns: [
    { header: "From Card *", format: "6 to 12 digits", example: "123456" },
    { header: "To Card *", format: "6 to 12 digits", example: "123500" },
    { header: "Status *", format: "Allow, Block, Inactive", example: "Allow" },
    { header: "Card Type", format: "POINT, CASH, MADA", example: "POINT" },
    { header: "Scheme", format: "Visa, MasterCard, etc", example: "Visa" },
    { header: "Type", format: "Credit, Debit, etc", example: "Credit" },
    { header: "Description", format: "Any text (optional)", example: "Allowed BIN" },
  ],
  resultColumns: [
    { key: "from", label: "From Card" },
    { key: "to", label: "To Card" },
    { key: "status", label: "Status", format: formatBinStatus },
    { key: "cardType", label: "Card Type" },
    { key: "scheme", label: "Scheme" },
    { key: "type", label: "Type" },
    { key: "description", label: "Description" },
  ],
  valueKey: "from",
  mode: "binConfig",
  apiEndpoint: "/bin-config/bulk-create",
  payloadKey: "bins",
  validateRow: (row) => {
    const from = String(row["From Card"] || "").trim();
    const to = String(row["To Card"] || "").trim();
    const status = String(row["Status"] || "").trim().toLowerCase();

    if (!from) return { valid: false, error: "From Card is required" };
    if (!to) return { valid: false, error: "To Card is required" };
    if (!status) return { valid: false, error: "Status is required" };

    const validStatuses = ["allow", "block", "inactive"];
    if (!validStatuses.includes(status)) {
      return {
        valid: false,
        error: `Status must be one of: ${validStatuses.join(", ")}`,
      };
    }

    if (!/^\d+$/.test(from) || /^0+$/.test(from)) {
      return { valid: false, error: "From Card must contain only numbers and cannot be all zeros" };
    }
    if (!/^\d+$/.test(to) || /^0+$/.test(to)) {
      return { valid: false, error: "To Card must contain only numbers and cannot be all zeros" };
    }

    // Each BIN must be 6 to 12 digits (same as manual Add/Edit)
    if (from.length < 6 || from.length > 12) {
      return { valid: false, error: "From Card must be 6 to 12 digits" };
    }
    if (to.length < 6 || to.length > 12) {
      return { valid: false, error: "To Card must be 6 to 12 digits" };
    }

    if (from.startsWith("0") || to.startsWith("0")) {
      return { valid: false, error: "From and To Card cannot start with 0" };
    }

    // From and To must have the same number of digits (e.g. 6 & 6, or 9 & 9)
    if (from.length !== to.length) {
      return { valid: false, error: "BIN length not matched" };
    }

    if (Number(from) > Number(to)) {
      return {
        valid: false,
        error: "To Card must be greater than or equal to From Card",
      };
    }

    return { valid: true };
  },
  transformRow: (row) => {
    const status = String(row["Status"] || "").trim().toLowerCase();
    const statusValue = status === "inactive" ? "inactive" : status === "allow";
    return {
      from: String(row["From Card"] || "").trim(),
      to: String(row["To Card"] || "").trim(),
      status: statusValue,
      cardType: String(row["Card Type"] || "").trim() || null,
      scheme: String(row["Scheme"] || "").trim() || null,
      // "credit" → "Credit", matching the manual Type dropdown values
      type: normalizeLabel(row["Type"]) || null,
      description: String(row["Description"] || "").trim() || "",
    };
  },
};

// ─── whitelistipaddress ─────────────────────────────────────────────────────

const whitelistIpConfig: BulkUploadConfig = {
  ruleType: "whitelistipaddress",
  title: "Whitelist IP Address",
  itemLabel: "IP address",
  itemLabelPlural: "IP addresses",
  uploadButtonLabel: "Upload IPs",
  templateFilePrefix: "bulk-whitelist-ip-template",
  resultsFilePrefix: "bulk-whitelist-ip-results",
  templateHeaders: ["IP Address", "Range End", "Status"],
  requiredHeaders: ["IP Address"],
  sampleData: [["192.168.1.10", "192.168.1.50", "Active"]],
  referenceColumns: [
    { header: "IP Address *", format: "Valid IPv4, e.g. 192.168.1.10", example: "192.168.1.10", required: true },
    { header: "Range End", format: "Valid IPv4 (optional)", example: "192.168.1.50" },
    { header: "Status", format: "Active, Inactive (default: Active)", example: "Active" },
  ],
  resultColumns: [
    { key: "value", label: "IP Address" },
    { key: "range_end", label: "Range End" },
    { key: "status", label: "Status" },
  ],
  valueKey: "value",
  mode: "monitoring",
  validateRow: (row) => {
    const ip = String(row["IP Address"] || "").trim();
    const rangeEnd = String(row["Range End"] || "").trim();
    const status = String(row["Status"] || "").trim();

    if (!ip) return { valid: false, error: "IP Address is required" };
    if (!IPV4_REGEX.test(ip)) {
      return { valid: false, error: "IP Address must be a valid IPv4 address" };
    }

    if (rangeEnd) {
      if (!IPV4_REGEX.test(rangeEnd)) {
        return { valid: false, error: "Range End must be a valid IPv4 address" };
      }
      if (ipToNumber(rangeEnd) <= ipToNumber(ip)) {
        return { valid: false, error: "Range End must be greater than IP Address" };
      }
    }

    if (status && !["Active", "Inactive"].includes(normalizeLabel(status))) {
      return { valid: false, error: "Status must be one of: Active, Inactive" };
    }

    return { valid: true };
  },
  transformRow: (row) => {
    const ip = String(row["IP Address"] || "").trim();
    const rangeEnd = String(row["Range End"] || "").trim();
    const statusRaw = String(row["Status"] || "").trim();
    const status = statusRaw ? normalizeLabel(statusRaw) : "Active";
    const entry: any = { value: ip, status };
    if (rangeEnd) entry.range_end = rangeEnd;
    return entry;
  },
};

// ─── cardscheme (Card Scheme blocking) ──────────────────────────────────────

const cardSchemeConfig: BulkUploadConfig = {
  ruleType: "cardscheme",
  title: "Card Scheme",
  itemLabel: "card scheme",
  itemLabelPlural: "card schemes",
  uploadButtonLabel: "Upload Schemes",
  templateFilePrefix: "bulk-card-scheme-template",
  resultsFilePrefix: "bulk-card-scheme-results",
  templateHeaders: ["Scheme Name", "Status"],
  requiredHeaders: ["Scheme Name", "Status"],
  sampleData: [["Visa", "Allow"]],
  referenceColumns: [
    { header: "Scheme Name *", format: "Scheme name, e.g. Visa, MasterCard", example: "Visa", required: true },
    { header: "Status *", format: "Allow, Block", example: "Allow" },
  ],
  resultColumns: [
    { key: "name", label: "Scheme Name" },
    {
      key: "status",
      label: "Status",
      format: (value) => (value === "allowed" ? "Allow" : "Block"),
    },
  ],
  valueKey: "name",
  mode: "cardScheme",
  validateRow: (row) => {
    const name = String(row["Scheme Name"] || "").trim();
    const status = String(row["Status"] || "").trim().toLowerCase();

    if (!name) return { valid: false, error: "Scheme Name is required" };
    if (!status) return { valid: false, error: "Status is required" };
    if (!["allow", "block"].includes(status)) {
      return { valid: false, error: "Status must be one of: Allow, Block" };
    }
    return { valid: true };
  },
  transformRow: (row) => ({
    name: String(row["Scheme Name"] || "").trim(),
    status:
      String(row["Status"] || "").trim().toLowerCase() === "allow"
        ? "allowed"
        : "blocked",
  }),
};

// ─── Generic single-value rules (countries, card, email, mobile, domain, UPI) ──

interface SimpleValueOptions {
  itemLabel: string;
  itemLabelPlural?: string;
  uploadButtonLabel: string;
  columnLabel: string;
  format?: string;
  example: string;
  validate?: (value: string) => string | null;
}

function makeSimpleValueConfig(
  ruleType: string,
  title: string,
  opts: SimpleValueOptions
): BulkUploadConfig {
  return {
    ruleType,
    title,
    itemLabel: opts.itemLabel,
    itemLabelPlural: opts.itemLabelPlural,
    uploadButtonLabel: opts.uploadButtonLabel,
    templateFilePrefix: `bulk-${ruleType}-template`,
    resultsFilePrefix: `bulk-${ruleType}-results`,
    templateHeaders: [opts.columnLabel],
    requiredHeaders: [opts.columnLabel],
    sampleData: [[opts.example]],
    referenceColumns: [
      {
        header: `${opts.columnLabel} *`,
        format: opts.format || opts.columnLabel,
        example: opts.example,
        required: true,
      },
    ],
    resultColumns: [{ key: "value", label: opts.columnLabel }],
    valueKey: "value",
    mode: "monitoring",
    validateRow: (row) => {
      const value = String(row[opts.columnLabel] || "").trim();
      if (!value) return { valid: false, error: `${opts.columnLabel} is required` };
      if (opts.validate) {
        const error = opts.validate(value);
        if (error) return { valid: false, error };
      }
      return { valid: true };
    },
    transformRow: (row) => ({
      value: String(row[opts.columnLabel] || "").trim(),
    }),
  };
}

const countryRuleTypes: [string, string][] = [
  ["restrictissuercountry", "Block Issuer Country"],
  ["restrictusercountry", "Block User Country"],
];

const countryConfigs: Record<string, BulkUploadConfig> = {};
countryRuleTypes.forEach(([ruleType, title]) => {
  countryConfigs[ruleType] = makeSimpleValueConfig(ruleType, title, {
    itemLabel: "country",
    uploadButtonLabel: "Upload Countries",
    columnLabel: "Country",
    format: "Country name, e.g. India",
    example: "India",
  });
});

const simpleValueConfigs: Record<string, BulkUploadConfig> = {
  restrictcard: makeSimpleValueConfig("restrictcard", "Block Card Number", {
    itemLabel: "card number",
    itemLabelPlural: "card numbers",
    uploadButtonLabel: "Upload Card Numbers",
    columnLabel: "Card Number",
    format: "Numeric card number",
    example: "4111111111111111",
    validate: (value) =>
      /^\d+$/.test(value) ? null : "Card Number must contain only numbers",
  }),
  restrictemail: makeSimpleValueConfig("restrictemail", "Block Email Address", {
    itemLabel: "email address",
    itemLabelPlural: "email addresses",
    uploadButtonLabel: "Upload Emails",
    columnLabel: "Email",
    format: "Email address, e.g. user@example.com",
    example: "user@example.com",
  }),
  restrictmobilenumber: makeSimpleValueConfig(
    "restrictmobilenumber",
    "Block Mobile Number",
    {
      itemLabel: "mobile number",
      itemLabelPlural: "mobile numbers",
      uploadButtonLabel: "Upload Mobile Numbers",
      columnLabel: "Mobile Number",
      format: "Mobile number with country code, e.g. +919876543210",
      example: "+919876543210",
    }
  ),
  restrictdomain: makeSimpleValueConfig("restrictdomain", "Block Domains", {
    itemLabel: "domain",
    uploadButtonLabel: "Upload Domains",
    columnLabel: "Domain",
    format: "Domain name, e.g. example.com",
    example: "example.com",
  }),
  restrictupi: makeSimpleValueConfig("restrictupi", "Block UPI / VPA", {
    itemLabel: "UPI ID",
    itemLabelPlural: "UPI IDs",
    uploadButtonLabel: "Upload UPIs",
    columnLabel: "UPI / VPA",
    format: "UPI ID, e.g. user@bank",
    example: "user@bank",
  }),
};

/** All rule types that support generic bulk upload. */
export const BULK_UPLOAD_RULE_TYPES: string[] = [
  "restrictbinrange",
  "whitelistipaddress",
  "restrictissuercountry",
  "restrictcard",
  "restrictusercountry",
  "restrictemail",
  "restrictmobilenumber",
  "restrictdomain",
  "restrictupi",
];

const configs: Record<string, BulkUploadConfig> = {
  restrictbinrange: binRangeConfig,
  whitelistipaddress: whitelistIpConfig,
  cardscheme: cardSchemeConfig,
  ...countryConfigs,
  ...simpleValueConfigs,
};

/** Resolve the bulk upload config for a rule type. */
export function getBulkUploadConfig(ruleType: string): BulkUploadConfig | null {
  return configs[ruleType] || null;
}
