import { Component, EventEmitter, inject, Input, Output } from "@angular/core";
import {
  PfAlertComponent, PfButtonComponent, PfFileUploadComponent, PfModalActionsComponent, PfSelectComponent, PfSelectOption, PfTableComponent, TableColumn,
  TableRow,
} from "../../../ui";
import { ApiService } from "../../../shared/services/api.service";

@Component({
  selector: "app-bulk-bin-upload-component",
  standalone: true,
  imports: [
    PfAlertComponent, PfButtonComponent, PfFileUploadComponent, PfModalActionsComponent, PfSelectComponent, PfTableComponent,
  ],
  templateUrl: "./bulk-bin-upload.component.html",
  styleUrl: "./bulk-bin-upload.component.scss",
})
export class BulkBinUploadComponent {
  @Input() merchantId: string | null = null;
  @Input() merchantOptions: PfSelectOption[] = [];
  @Output() onComplete = new EventEmitter<any>();

  private readonly apiService = inject(ApiService);

  selectedMerchantId = '';
  selectedMerchantOption: PfSelectOption | null = null;
  selectedFile: File | null = null;
  fileName = "";
  isUploading = false;
  uploadProgress = 0;
  uploadStatus: "idle" | "uploading" | "success" | "error" = "idle";
  uploadMessage = "";
  uploadErrorDetails: any[] = [];

  csvTemplate = {
    headers: [
      "From Card",
      "To Card",
      "Status",
      "Card Type",
      "Scheme",
      "Type",
      "Description",
    ],
    sampleData: [
      [
        "123456",
        "123500",
        "Allow",
        "POINT",
        "Visa",
        "Credit",
        "Sample BIN range",
      ],
    ],
  };

  protected readonly anySize = Number.MAX_SAFE_INTEGER;

  protected readonly formatColumns: TableColumn[] = [
    { key: "column", label: "Column" },
    { key: "accepts", label: "Accepted values", card: "summary" },
    { key: "example", label: "Example" },
  ];
  protected readonly formatRows: TableRow[] = [
    { id: 1, column: "From Card *", accepts: "6 to 12 digits", example: "123456" },
    { id: 2, column: "To Card *", accepts: "6 to 12 digits", example: "123500" },
    { id: 3, column: "Status *", accepts: "Allow, Block, Inactive", example: "Allow" },
    { id: 4, column: "Card Type", accepts: "POINT, CASH, MADA", example: "POINT" },
    { id: 5, column: "Scheme", accepts: "Visa, MasterCard, etc", example: "Visa" },
    { id: 6, column: "Type", accepts: "Credit, Debit, etc", example: "Credit" },
    { id: 7, column: "Description", accepts: "Any text (optional)", example: "Allowed BIN" },
  ];

  downloadTemplate(): void {
    let csvContent = this.csvTemplate.headers.map((h) => `"${h}"`).join(",");
    csvContent += "\n";

    this.csvTemplate.sampleData.forEach((row) => {
      const escapedRow = row.map((cell) => `"${String(cell || "")}"`).join(",");
      csvContent += escapedRow + "\n";
    });

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const link = document.createElement("a");
    const url = URL.createObjectURL(blob);

    link.setAttribute("href", url);
    link.setAttribute("download", "bulk-bin-template.csv");
    link.style.visibility = "hidden";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  onFileSelected(files: File[]): void {
    if (files.length > 0) {
      const file = files[0];

      if (!file.name.toLowerCase().endsWith(".csv")) {
        this.uploadStatus = "error";
        this.uploadMessage = "Please select a valid CSV file (.csv only)";
        this.selectedFile = null;
        this.fileName = "";
        return;
      }

      if (file.size > 5242880) {
        this.uploadStatus = "error";
        const fileSizeMB = (file.size / 1024 / 1024).toFixed(2);
        this.uploadMessage = `File size exceeds 5MB limit. File size: ${fileSizeMB}MB`;
        this.selectedFile = null;
        this.fileName = "";
        return;
      }

      this.selectedFile = file;
      this.fileName = file.name;
      this.uploadStatus = "idle";
      this.uploadMessage = "";
      this.uploadErrorDetails = [];
    }
  }

  private async parseCSV(file: File): Promise<any[]> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e: any) => {
        try {
          const csv = e.target.result;
          const lines = csv.split("\n").filter((line: string) => line.trim());

          if (lines.length < 2) {
            reject("CSV file must contain header and at least one data row");
            return;
          }

          const headerLine = lines[0];
          const headers = this.parseCSVLine(headerLine);

          const requiredHeaders = ["From Card", "To Card", "Status"];
          const missingHeaders = requiredHeaders.filter(
            (h) => !headers.includes(h)
          );
          if (missingHeaders.length > 0) {
            reject(`Missing required headers: ${missingHeaders.join(", ")}`);
            return;
          }

          const data = [];
          const errors: string[] = [];

          for (let i = 1; i < lines.length; i++) {
            if (!lines[i].trim()) continue;

            const values = this.parseCSVLine(lines[i]);
            const row: any = {};

            headers.forEach((header, index) => {
              row[header] = values[index] || "";
            });

            const validation = this.validateBINRow(row, i);
            if (validation.valid) {
              data.push(this.transformBINRow(row));
            } else {
              errors.push(`Row ${i + 1}: ${validation.error}`);
            }
          }

          if (data.length === 0) {
            reject(`No valid rows found in CSV. Errors: ${errors.join("; ")}`);
            return;
          }

          if (errors.length > 0) {
            this.uploadErrorDetails = errors;
          }

          resolve(data);
        } catch (error: any) {
          reject(`CSV parsing error: ${error.message}`);
        }
      };
      reader.onerror = () => reject("File read error");
      reader.readAsText(file);
    });
  }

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

  private validateBINRow(
    row: any,
    rowNumber: number
  ): { valid: boolean; error?: string } {
    const from = String(row["From Card"] || "").trim();
    const to = String(row["To Card"] || "").trim();
    const status = String(row["Status"] || "").trim().toLowerCase();

    if (!from) {
      return { valid: false, error: "From Card is required" };
    }
    if (!to) {
      return { valid: false, error: "To Card is required" };
    }
    if (!status) {
      return { valid: false, error: "Status is required" };
    }

    const validStatuses = ["allow", "block", "inactive"];
    if (!validStatuses.includes(status)) {
      return {
        valid: false,
        error: `Status must be one of: ${validStatuses.join(", ")}`,
      };
    }

    if (!/^\d+$/.test(from)) {
      return { valid: false, error: "From Card must contain only numbers" };
    }
    if (!/^\d+$/.test(to)) {
      return { valid: false, error: "To Card must contain only numbers" };
    }

    if (from.startsWith("0") || to.startsWith("0")) {
      return { valid: false, error: "From and To Card cannot start with 0" };
    }

    if (from.length < 6 || from.length > 12 || from.length !== to.length) {
      return {
        valid: false,
        error: "From and To Card must be 6 to 12 digits each",
      };
    }

    if (Number(from) > Number(to)) {
      return {
        valid: false,
        error: "From Card must be less than or equal to To Card",
      };
    }

    return { valid: true };
  }

  private transformBINRow(row: any): any {
    const status = String(row["Status"] || "").trim().toLowerCase();
    const statusValue = status === "inactive" ? "inactive" : (status === "allow");

    return {
      from: String(row["From Card"] || "").trim(),
      to: String(row["To Card"] || "").trim(),
      status: statusValue,
      cardType: String(row["Card Type"] || "").trim() || null,
      scheme: String(row["Scheme"] || "").trim() || null,
      type: String(row["Type"] || "").trim() || null,
      description: String(row["Description"] || "").trim() || "",
    };
  }

  async uploadBulkBINs(): Promise<void> {
    if (!this.selectedFile) {
      this.uploadStatus = "error";
      this.uploadMessage = "Please select a file";
      return;
    }

    if (!this.selectedMerchantId) {
      this.uploadStatus = "error";
      this.uploadMessage = "Please select a merchant";
      return;
    }

    this.isUploading = true;
    this.uploadStatus = "uploading";
    this.uploadMessage = "Processing CSV file...";
    this.uploadProgress = 0;

    try {
      const parsedData = await this.parseCSV(this.selectedFile);
      this.uploadProgress = 40;

      const payload = {
        merchant_id: this.selectedMerchantId,
        bins: parsedData,
      };

      this.uploadProgress = 60;

      this.apiService.post("/bin-config/bulk-create", payload).subscribe({
        next: (response: any) => {
          this.isUploading = false;

          if (response.status === true) {
            this.uploadStatus = "success";
            this.uploadProgress = 100;
            const successCount = response.data?.insertedCount || 0;
            const skippedCount = response.data?.skippedCount || 0;
            this.uploadMessage = `Successfully uploaded ${successCount} BIN(s)${skippedCount > 0 ? ` (${skippedCount} skipped)` : ""}. Downloading the results file...`;
            
            this.generateResultsCSV(parsedData, response.data);

            setTimeout(() => {
              this.onComplete.emit({
                status: true,
                message: `${successCount} BIN(s) inserted successfully. Check the downloaded results file for details.`,
                data: response.data,
              });
            }, 1500);
          } else {
            this.uploadStatus = "error";
            this.uploadMessage = response.message || "Failed to upload BINs";
            this.uploadErrorDetails = response.data?.errors || [];
          }
        },
        error: (error: any) => {
          this.isUploading = false;
          this.uploadStatus = "error";
          const errorMsg = error?.error?.message || error?.message || "Failed to upload BINs";
          this.uploadMessage = errorMsg;
          this.uploadErrorDetails = error?.error?.data?.errors || [];
        },
      });
    } catch (error: any) {
      this.isUploading = false;
      this.uploadStatus = "error";
      this.uploadMessage = error || "CSV parsing failed";
    }
  }

  resetUpload(): void {
    // Clear merchant selection
    this.selectedMerchantId = '';
    this.selectedMerchantOption = null;
    
    // Clear file upload state
    this.selectedFile = null;
    this.fileName = "";
    
    // Clear upload status
    this.uploadStatus = "idle";
    this.uploadMessage = "";
    this.uploadProgress = 0;
    this.uploadErrorDetails = [];
  }

  private generateResultsCSV(parsedData: any[], uploadResults: any): void {
    try {
      const resultsWithStatus = parsedData.map((bin, index) => ({
        ...bin,
        inserted: uploadResults.resultDetails?.[index]?.inserted !== false ? "Successful" : "Unsuccessful",
        remark: uploadResults.resultDetails?.[index]?.error || ""
      }));

      let csvContent = '"From Card","To Card","Status","Card Type","Scheme","Type","Description","Inserted","Remark"\n';
      resultsWithStatus.forEach((row) => {
        const cells = [
          this.escapeCSV(String(row.from || "")),
          this.escapeCSV(String(row.to || "")),
          this.escapeCSV(this.formatStatus(row.status)),
          this.escapeCSV(String(row.cardType || "")),
          this.escapeCSV(String(row.scheme || "")),
          this.escapeCSV(String(row.type || "")),
          this.escapeCSV(String(row.description || "")),
          this.escapeCSV(row.inserted),
          row.inserted === "Unsuccessful" ? this.escapeCSV(row.remark) : ""
        ];
        csvContent += cells.join(",") + "\n";
      });

      const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
      const link = document.createElement("a");
      const url = URL.createObjectURL(blob);

      const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, -5);
      const fileName = `bulk-bin-upload-results-${timestamp}.csv`;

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

  private formatStatus(status: any): string {
    if (status === true) return "Allow";
    if (status === false) return "Block";
    if (status === "inactive") return "Inactive";
    return String(status);
  }

  private escapeCSV(value: string): string {
    if (!value) return '""';
    const escaped = value.replace(/"/g, '""');
    return `"${escaped}"`;
  }
}
