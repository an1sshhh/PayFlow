/**
 * MIS Config Models & Interfaces
 */

export interface ColumnDefinition {
  fieldName: string;
  mappingFieldName?: string;
  type?: 'String' | 'Number' | 'AlphaNumeric' | 'Date' | 'Time';
  fixedValue?: string;
  alignment?: 'Left' | 'Right';
  padding?: number;
  /** PREFIX — literal string prepended to the value */
  startValue?: string;
  /** SUFFIX — literal string appended to the value */
  endValue?: string;
}

/**
 * Merchant mapping stored on a MIS Config.
 * Selecting "All Merchants" persists every merchant explicitly.
 */
export interface MerchantRef {
  merchantId: string;
  mid: string;
  name: string;
}

/** Merchant option as returned by /base/list for dropdowns */
export interface MerchantOption {
  _id: string;
  name?: string;
  mid?: string;
}

export interface MisConfig {
  _id?: string;
  title: string;
  fileType: 'CSV' | 'TXT' | 'XLSX' | 'WRI' | 'RPT';
  fieldSeparation?: string;
  status: boolean;
  columns: ColumnDefinition[];
  merchants?: MerchantRef[];
  fileNamePattern?: string;
  createdBy?: string;
  createdByName?: string;
  updatedBy?: string;
  updatedByName?: string;
  isDeleted?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface ReferenceData {
  columnFieldNames: string[];
  merchantColumns: string[];
  orderColumns: string[];
  refundColumns: string[];
  fileTypeOptions: string[];
  typeOptions: string[];
  alignmentOptions: string[];
  regexPatterns: Record<string, string>;
  fieldTypeMapping: Record<string, FieldTypeInfo>;
}

export interface FieldTypeInfo {
  type: string;
  isRequired: boolean;
  description: string;
}

export interface ApiResponse<T> {
  status: boolean;
  message: string;
  data: T;
  error: unknown;
  pagination?: {
    currentPage: number;
    limit: number;
    totalPages: number;
    totalItems: number;
  };
}
