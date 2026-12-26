import {
  ChangeDetectorRef,
  Component,
  EventEmitter,
  inject,
  Input,
  Output,
  ViewChild,
  ElementRef,
} from "@angular/core";
import { CommonModule } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { firstValueFrom } from "rxjs";
import { VmsButtonComponent } from "../../../../../../../shared/components/forms-components/vms-button/vms-button.component";
import { VmsInputComponent } from "../../../../../../../shared/components/forms-components/vms-input/vms-input.component";
import { ApiService } from "../../../../../../../shared/services/api.service";
import { VmsSpinnerComponent } from "../../../../../../../shared/components/ui-components/vms-spinner/vms-spinner.component";
import {
  BulkUploadConfig,
  getBulkUploadConfig,
} from "./bulk-upload.config";

interface UploadResult {
  resultDetails: { inserted: boolean; error: string }[];
  insertedCount: number;
  skippedCount: number;
  rawData?: any;
}

interface ParsedCSV {
  data: any[];
  /** Original CSV line number (1-based, header = 1) of each entry in `data`. */
  rowNumbers: number[];
}

/** Error carrying a per-row issue list for the "Issues found" panel. */
class BulkUploadError extends Error {
  constructor(message: string, public details: string[] = []) {
    super(message);
  }
}

/**
 * Generic bulk upload for all Velocity & Monitoring rules.
 *
 * Built on the original BIN-range bulk upload component — the shared CSV
 * parsing, file handling, error UI and results download are unchanged. The
 * component is now configuration-driven: the CSV template, per-row
 * validation/transform, duplicate-detection key and submission strategy come
 * from the rule's `BulkUploadConfig`.
 *
 * Submission strategies:
 *  - binConfig  → POST straight to /bin-config/bulk-create (restrictbinrange,
 *                 unchanged behaviour).
 *  - monitoring → merge rows into merchant.monitoring / payout_monitoring and
 *                 persist via /base/create (same endpoint the manual add-rule
 *                 flow uses), returning per-row results computed client-side.
 */
@Component({
  selector: "app-bulk-bin-upload",
  standalone: true,
  imports: [CommonModule, FormsModule, VmsButtonComponent, VmsInputComponent, VmsSpinnerComponent],
  templateUrl: "./bulk-bin-upload.component.html",
  styleUrl: "./bulk-bin-upload.component.scss",
})
export class BulkBinUploadComponent {
  @Input() merchantId: string | null = null;
  @Input() ruleType = "restrictbinrange";
  @Input() title = "";
  @Input() isPayout = false;
  @Output() onComplete = new EventEmitter<any>();

  private readonly apiService = inject(ApiService);
  // The app root is OnPush, so state changed after an await/HTTP response is
  // only rendered once this view is marked for check.
  private readonly cdr = inject(ChangeDetectorRef);

  @ViewChild("fileInput") fileInput!: ElementRef<HTMLInputElement>;

  selectedFile: File | null = null;
  fileName = "";
  isUploading = false;
  uploadProgress = 0;
  uploadStatus: "idle" | "uploading" | "success" | "error" = "idle";
  uploadMessage = "";
  uploadErrorDetails: any[] = [];

  /** Config for the active rule type (falls back to restrictbinrange). */
  get config(): BulkUploadConfig {
    return getBulkUploadConfig(this.ruleType) || getBulkUploadConfig("restrictbinrange")!;
  }

  /**
   * Download CSV template with sample data
   */
  downloadTemplate(): void {
    let csvContent = this.config.templateHeaders.map((h) => `"${h}"`).join(",");
    csvContent += "\n";

    this.config.sampleData.forEach((row) => {
      const escapedRow = row.map((cell) => `"${String(cell || "")}"`).join(",");
      csvContent += escapedRow + "\n";
    });

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const link = document.createElement("a");
    const url = URL.createObjectURL(blob);

    link.setAttribute("href", url);
    link.setAttribute("download", `${this.config.templateFilePrefix}.csv`);
    link.style.visibility = "hidden";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  /**
   * Handle file selection
   */
  onFileSelected(event: any): void {
    const files: FileList = event.target.files;
    if (files && files.length > 0) {
      const file = files[0];
      // Clear the native input so re-selecting the same (fixed) file fires
      // change again; the File reference is kept in selectedFile
      event.target.value = "";

      // Validate file type
      if (!file.name.toLowerCase().endsWith(".csv")) {
        this.rejectSelectedFile("Please select a valid CSV file.");
        return;
      }

      if (file.size === 0) {
        this.rejectSelectedFile("The selected file is empty.");
        return;
      }

      // Validate file size (max 5MB)
      if (file.size > 5 * 1024 * 1024) {
        this.rejectSelectedFile("File size exceeds 5MB limit.");
        return;
      }

      this.selectedFile = file;
      this.fileName = file.name;
      this.uploadStatus = "idle";
      this.uploadMessage = "";
      this.uploadErrorDetails = [];
    }
  }

  /**
   * Show a file-selection error and drop the previous selection so a stale
   * file can't be uploaded while the error is displayed.
   */
  private rejectSelectedFile(message: string): void {
    this.selectedFile = null;
    this.fileName = "";
    if (this.fileInput) {
      this.fileInput.nativeElement.value = "";
    }
    this.uploadStatus = "error";
    this.uploadMessage = message;
    this.uploadErrorDetails = [];
  }

  /**
   * Parse CSV file and validate data. Rejects with a BulkUploadError listing
   * every invalid row, so nothing is uploaded until the whole file is valid.
   */
  private async parseCSV(file: File): Promise<ParsedCSV> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e: any) => {
        try {
          // Strip the UTF-8 BOM Excel adds, otherwise the first header
          // ("From Card") is not recognised
          const csv = String(e.target.result || "").replace(/^﻿/, "");
          const lines: string[] = csv.split(/\r?\n/);

          const headerIndex = lines.findIndex((line) => line.trim());
          if (headerIndex === -1) {
            reject(new BulkUploadError("CSV file is empty"));
            return;
          }

          // Parse header
          const headers = this.parseCSVLine(lines[headerIndex]);

          // Validate headers
          const missingHeaders = this.config.requiredHeaders.filter(
            (h) => !headers.includes(h)
          );
          if (missingHeaders.length > 0) {
            reject(
              new BulkUploadError(
                `Missing required headers: ${missingHeaders.join(", ")}. Please use the downloaded CSV template.`
              )
            );
            return;
          }

          // Parse data rows
          const data = [];
          const rowNumbers: number[] = [];
          const errors: string[] = [];

          for (let i = headerIndex + 1; i < lines.length; i++) {
            const values = this.parseCSVLine(lines[i]);

            // Skip blank lines and rows of empty cells (",,,," left by Excel)
            if (values.every((value) => !value)) continue;

            const row: any = {};
            headers.forEach((header, index) => {
              row[header] = values[index] || "";
            });

            // Validate row (row number as seen in a spreadsheet)
            const rowNumber = i + 1;
            const validation = this.config.validateRow(row, rowNumber);
            if (validation.valid) {
              data.push(this.config.transformRow(row));
              rowNumbers.push(rowNumber);
            } else {
              errors.push(`Row ${rowNumber}: ${validation.error}`);
            }
          }

          if (errors.length > 0) {
            reject(
              new BulkUploadError(
                `${errors.length} invalid row(s) found in CSV. Please fix them and upload again.`,
                errors
              )
            );
            return;
          }

          if (data.length === 0) {
            reject(new BulkUploadError("CSV file must contain at least one data row"));
            return;
          }

          resolve({ data, rowNumbers });
        } catch (error: any) {
          reject(new BulkUploadError(`CSV parsing error: ${error?.message || error}`));
        }
      };
      reader.onerror = () =>
        reject(new BulkUploadError("File read error. Please select the file again."));
      reader.readAsText(file);
    });
  }

  /**
   * Parse CSV line handling quoted values
   */
  private parseCSVLine(line: string): string[] {
    const result = [];
    let current = "";
    let insideQuotes = false;

    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      const nextChar = line[i + 1];

      if (char === '"') {
        if (insideQuotes && nextChar === '"') {
          current += '"';
          i++;
        } else {
          insideQuotes = !insideQuotes;
        }
      } else if (char === "," && !insideQuotes) {
        result.push(current.trim());
        current = "";
      } else {
        current += char;
      }
    }

    result.push(current.trim());
    return result;
  }

  /**
   * Submit parsed rows via the dedicated BIN bulk API (restrictbinrange).
   * Payload and endpoint come from the config — unchanged behaviour.
   */
  private async submitBinConfig(parsedData: any[]): Promise<UploadResult> {
    const payload = {
      merchant_id: this.merchantId,
      [this.config.payloadKey || "bins"]: parsedData,
    };

    const response: any = await firstValueFrom(
      this.apiService.post(this.config.apiEndpoint || "/bin-config/bulk-create", payload)
    );

    if (response?.status !== true) {
      throw new BulkUploadError(
        response?.message || "Failed to upload",
        response?.data?.errors || []
      );
    }

    const resultDetails = (response.data?.resultDetails || []).map(
      (d: any) => ({ inserted: d.inserted !== false, error: d.error || "" })
    );

    return {
      resultDetails,
      insertedCount: response.data?.insertedCount || 0,
      skippedCount: response.data?.skippedCount || 0,
      rawData: response.data,
    };
  }

  /**
   * Merge parsed rows into merchant.monitoring / payout_monitoring and persist
   * via /base/create — the same flow the manual add-rule uses. Per-row results
   * (duplicates vs. existing rules and within the batch) are computed here.
   */
  private async submitMonitoring(parsedData: any[]): Promise<UploadResult> {
    const merchantRes: any = await firstValueFrom(
      this.apiService.get(`/merchant/velocity/byid/${this.merchantId}`)
    );

    const monitoringField = this.isPayout ? "payout_monitoring" : "monitoring";
    const existingMonitoring = merchantRes?.data?.[monitoringField] || {};
    const existingList = Array.isArray(existingMonitoring[this.ruleType])
      ? existingMonitoring[this.ruleType]
      : [];

    const valueKey = this.config.valueKey;
    const existingKeys = new Set(
      existingList.map((item: any) => String(item?.[valueKey] ?? "").toLowerCase())
    );
    const batchKeys = new Set();
    const resultDetails: { inserted: boolean; error: string }[] = [];
    const newList = [...existingList];

    parsedData.forEach((item: any) => {
      const key = String(item?.[valueKey] ?? "").toLowerCase();

      if (!key) {
        resultDetails.push({ inserted: false, error: `${this.config.itemLabel} is required` });
        return;
      }
      if (batchKeys.has(key) || existingKeys.has(key)) {
        resultDetails.push({
          inserted: false,
          error: "This value already exists for this merchant",
        });
        return;
      }

      batchKeys.add(key);
      existingKeys.add(key);
      newList.push(item);
      resultDetails.push({ inserted: true, error: "" });
    });

    const monitoring = { ...existingMonitoring, [this.ruleType]: newList };

    const saveRes: any = await firstValueFrom(
      this.apiService.post("/base/create", {
        model: "merchant",
        data: { _id: this.merchantId, [monitoringField]: monitoring },
      })
    );

    if (saveRes?.status !== true) {
      throw new Error(saveRes?.message || "Failed to save rules");
    }

    const insertedCount = resultDetails.filter((r) => r.inserted).length;
    const skippedCount = resultDetails.filter((r) => !r.inserted).length;

    return { resultDetails, insertedCount, skippedCount, rawData: saveRes.data };
  }

  /**
   * Merge parsed rows into the merchant's card scheme allow/block lists.
   * Scheme names are resolved against the global card schema registry and the
   * config is persisted via /api/merchant-card-scheme-config/upsert — the same
   * call the manual card-scheme add flow uses. Per-row results (unknown scheme
   * or already present in the target list) are computed here.
   */
  private async submitCardScheme(parsedData: any[]): Promise<UploadResult> {
    // Load the global scheme registry (name → id)
    const schemesRes: any = await firstValueFrom(
      this.apiService.get("/api/card-schema-regex/active")
    );
    const schemes: any[] = schemesRes?.data || [];
    const schemeIdByName = new Map<string, string>();
    schemes.forEach((s: any) => {
      if (s?._id && s?.name) {
        schemeIdByName.set(String(s.name).toLowerCase(), s._id);
      }
    });

    // Load the merchant's current config
    const configRes: any = await firstValueFrom(
      this.apiService.get(`/api/merchant-card-scheme-config/${this.merchantId}`)
    );
    const config = configRes?.data || {};
    let allowedIds: string[] = (config.allowed_schemes || [])
      .map((s: any) => s._id)
      .filter(Boolean);
    let blockedIds: string[] = (config.blocked_schemes || [])
      .map((s: any) => s._id)
      .filter(Boolean);

    const allowedNames = new Set(
      (config.allowed_schemes || []).map((s: any) => String(s.name || "").toLowerCase())
    );
    const blockedNames = new Set(
      (config.blocked_schemes || []).map((s: any) => String(s.name || "").toLowerCase())
    );

    const resultDetails: { inserted: boolean; error: string }[] = [];
    const batchKeys = new Set<string>();

    parsedData.forEach((item: any) => {
      const nameKey = String(item?.name || "").toLowerCase();
      const schemeId = schemeIdByName.get(nameKey);

      if (!schemeId) {
        resultDetails.push({
          inserted: false,
          error: `Scheme "${item?.name || ""}" not found in the card scheme registry`,
        });
        return;
      }

      if (item.status === "allowed") {
        if (allowedNames.has(nameKey) || batchKeys.has(`allowed:${nameKey}`)) {
          resultDetails.push({
            inserted: false,
            error: "Scheme is already allowed for this merchant",
          });
          return;
        }
        // If it was blocked, move it to the allowed list
        if (blockedNames.has(nameKey)) {
          blockedNames.delete(nameKey);
          blockedIds = blockedIds.filter((id: string) => id !== schemeId);
        }
        batchKeys.add(`allowed:${nameKey}`);
        allowedNames.add(nameKey);
        allowedIds.push(schemeId);
      } else {
        if (blockedNames.has(nameKey) || batchKeys.has(`blocked:${nameKey}`)) {
          resultDetails.push({
            inserted: false,
            error: "Scheme is already blocked for this merchant",
          });
          return;
        }
        // If it was allowed, move it to the blocked list
        if (allowedNames.has(nameKey)) {
          allowedNames.delete(nameKey);
          allowedIds = allowedIds.filter((id: string) => id !== schemeId);
        }
        batchKeys.add(`blocked:${nameKey}`);
        blockedNames.add(nameKey);
        blockedIds.push(schemeId);
      }

      resultDetails.push({ inserted: true, error: "" });
    });

    const payload = {
      merchant_id: this.merchantId,
      enabled: config.enabled ?? true,
      allowed_schemes: allowedIds,
      blocked_schemes: blockedIds,
    };

    const saveRes: any = await firstValueFrom(
      this.apiService.post("/api/merchant-card-scheme-config/upsert", payload)
    );

    if (saveRes?.status !== true) {
      throw new Error(saveRes?.message || "Failed to save card schemes");
    }

    const insertedCount = resultDetails.filter((r) => r.inserted).length;
    const skippedCount = resultDetails.filter((r) => !r.inserted).length;

    return { resultDetails, insertedCount, skippedCount, rawData: saveRes.data };
  }

  /**
   * Upload bulk data via the configured submission strategy
   */
  async uploadBulkData(): Promise<void> {
    // Guard against double submission
    if (this.isUploading) return;

    if (!this.selectedFile) {
      this.uploadStatus = "error";
      this.uploadMessage = "Please select a file";
      return;
    }

    if (!this.merchantId) {
      this.uploadStatus = "error";
      this.uploadMessage = "Merchant ID is missing";
      return;
    }

    this.isUploading = true;
    this.uploadStatus = "uploading";
    this.uploadMessage = "Processing CSV file...";
    this.uploadProgress = 0;
    this.uploadErrorDetails = [];
    this.cdr.markForCheck();

    try {
      // Parse + validate CSV (rejects if any row is invalid)
      const { data: parsedData, rowNumbers } = await this.parseCSV(this.selectedFile);

      this.uploadProgress = 60;
      this.uploadMessage = `Uploading ${parsedData.length} row(s)...`;
      this.cdr.markForCheck();

      // Upload to backend
      const result = this.config.mode === "binConfig"
        ? await this.submitBinConfig(parsedData)
        : (this.config.mode === "cardScheme"
          ? await this.submitCardScheme(parsedData)
          : await this.submitMonitoring(parsedData));

      this.isUploading = false;

      // Server reports status:true even when every row was skipped
      // (duplicates/overlaps) — treat "nothing inserted" as a failure.
      if (result.insertedCount === 0) {
        this.uploadStatus = "error";
        this.uploadProgress = 0;
        this.uploadMessage = "No records were uploaded. Please review the issues below — the results file has been downloaded.";
        this.uploadErrorDetails = this.getRowErrors(result, rowNumbers);
        this.cdr.markForCheck();
        this.generateResultsCSV(parsedData, result);
        return;
      }

      this.uploadStatus = "success";
      this.uploadProgress = 100;
      const noun = result.insertedCount === 1
        ? this.config.itemLabel
        : (this.config.itemLabelPlural || `${this.config.itemLabel}s`);
      this.uploadMessage = `Successfully uploaded ${result.insertedCount} ${noun}${result.skippedCount > 0 ? ` (${result.skippedCount} skipped)` : ""}\n\n📥 Downloading results file...`;

      this.cdr.markForCheck();

      // Generate and download result CSV
      this.generateResultsCSV(parsedData, result);

      // Emit completion with message to check results
      setTimeout(() => {
        this.onComplete.emit({
          status: true,
          message: `${result.insertedCount} ${noun} inserted successfully. Check the downloaded results file for details.`,
          data: result.rawData,
        });
      }, 1500);
    } catch (error: any) {
      this.isUploading = false;
      this.uploadStatus = "error";
      this.uploadProgress = 0;
      this.uploadMessage =
        error?.message || (typeof error === "string" ? error : "") || "Upload failed";
      this.uploadErrorDetails = error instanceof BulkUploadError ? error.details : [];
      this.cdr.markForCheck();
    }
  }

  /**
   * Per-row failure reasons from the upload result, numbered by CSV line.
   */
  private getRowErrors(result: UploadResult, rowNumbers: number[]): string[] {
    const errors = result.resultDetails
      .map((detail, index) =>
        detail.inserted
          ? ""
          : `Row ${rowNumbers[index] ?? index + 2}: ${detail.error || "Not inserted"}`
      )
      .filter(Boolean);

    return errors.length > 0 ? errors : result.rawData?.errors || [];
  }

  /**
   * Reset upload state
   */
  resetUpload(): void {
    // Clear selected file + reset the underlying <input type="file"> so the
    // same file can be chosen again (change event would not fire otherwise)
    this.selectedFile = null;
    this.fileName = "";
    if (this.fileInput) {
      this.fileInput.nativeElement.value = "";
    }

    this.uploadStatus = "idle";
    this.uploadMessage = "";
    this.uploadProgress = 0;
    this.uploadErrorDetails = [];
  }

  /**
   * Generate results CSV with insertion status and remarks
   */
  private generateResultsCSV(parsedData: any[], uploadResults: UploadResult): void {
    try {
      // Map results to original data with status
      const resultsWithStatus = parsedData.map((item, index) => ({
        ...item,
        inserted: uploadResults.resultDetails?.[index]?.inserted !== false ? "Successful" : "Unsuccessful",
        remark: uploadResults.resultDetails?.[index]?.error || ""
      }));

      // Build CSV content
      let csvContent = this.config.resultColumns
        .map((col) => `"${col.label}"`)
        .concat('"Inserted"', '"Remark"')
        .join(",") + "\n";

      resultsWithStatus.forEach((row) => {
        const cells = this.config.resultColumns.map((col) => {
          const value = (row as any)[col.key];
          return this.escapeCSV(col.format ? col.format(value) : String(value ?? ""));
        });
        cells.push(this.escapeCSV(row.inserted));
        cells.push(row.inserted === "Unsuccessful" ? this.escapeCSV(row.remark) : "");
        csvContent += cells.join(",") + "\n";
      });

      // Generate blob and download
      const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
      const link = document.createElement("a");
      const url = URL.createObjectURL(blob);

      const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, -5);
      const fileName = `${this.config.resultsFilePrefix}-${timestamp}.csv`;

      link.setAttribute("href", url);
      link.setAttribute("download", fileName);
      link.style.visibility = "hidden";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (error) {
      console.error("Error generating results CSV:", error);
    }
  }

  /**
   * Escape CSV field values (handle quotes and commas)
   */
  private escapeCSV(value: string): string {
    if (!value) return '""';
    const escaped = value.replace(/"/g, '""');
    return `"${escaped}"`;
  }
}
