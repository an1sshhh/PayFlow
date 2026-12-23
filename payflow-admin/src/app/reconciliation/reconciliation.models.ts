/** File-based reconciliation (reference panel 'Upload File'); no PayFlow API yet. */

/** What an uploaded file is reconciled against. */
export type ReconUploadTarget = 'MERCHANT' | 'ACQUIRER';

export const RECON_UPLOAD_TARGET_LABELS: Record<ReconUploadTarget, string> = {
  MERCHANT: 'Merchant',
  ACQUIRER: 'Acquirer',
};

/** One uploaded reconciliation file and its result. */
export interface ReconUpload {
  id: string;
  createdAt: string | null;
  target: ReconUploadTarget | null;
  /** Merchant or acquirer name. */
  name: string;
  /** Merchant id or acquirer code it was run for. */
  targetId: string;
  fromDate: string | null;
  toDate: string | null;
  status: string;
}

/** Filter row of the uploaded files list ('YYYY-MM-DD' picker values). */
export interface ReconUploadFilters {
  from: string;
  to: string;
  target: ReconUploadTarget | null;
  targetId: string | null;
}

/** Body of the planned list (`POST base/getrecon`). */
export interface ReconUploadListRequest {
  page: number;
  pagesize: number;
  sortby: 'createdAt';
  sortdirection: -1;
  filters: {
    from?: string;
    to?: string;
    recon_type?: ReconUploadTarget;
    recon_id?: string;
  };
}

/** The upload form's value. */
export interface ReconUploadForm {
  from: string;
  to: string;
  target: ReconUploadTarget | null;
  targetId: string | null;
  file: File | null;
}

/** Prefill of the upload form ('Edit' on a listed file). */
export type ReconUploadPrefill = Omit<ReconUploadForm, 'file'>;

export const RECON_UPLOAD_MAX_BYTES = 5 * 1024 * 1024;
export const RECON_SAMPLE_FILE_NAME = 'sample_recon_file.csv';
