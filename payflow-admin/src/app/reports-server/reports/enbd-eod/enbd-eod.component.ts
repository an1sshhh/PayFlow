import { Component, OnInit, OnDestroy, inject, ChangeDetectorRef } from '@angular/core';
import { CommonModule, DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject, of, takeUntil } from 'rxjs';
import { catchError } from 'rxjs/operators';

// VMS Components
import { VmsSpinnerComponent } from '../../../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsToastComponent } from '../../../shared/components/notification-components/vms-toast/vms-toast.component';

// Services
import { ApiService } from '../../../shared/services/api.service';
import { environment } from '../../../../environments/environment';

export interface EodRow {
  api_key: string;
  terminal_name: string;
  totalAmount: number;
  capturedAmount: number;
  successPercent: number;
  totalTxn: number;
  capturedTxn: number;
  cashAmount: number; cashTxn: number;
  cashPtsAmount: number; cashPtsTxn: number;
  pointsAmount: number; pointsTxn: number;
  emiAmount: number; emiTxn: number;
  ptpAmount: number; ptpTxn: number;
  // Captured-only per-method txn + amount (Payments Breakdown shows captured only)
  cashCapTxn?: number;
  cashCapAmount?: number;
  cashPtsCapTxn?: number;
  cashPtsCapAmount?: number;
  pointsCapTxn?: number;
  pointsCapAmount?: number;
  emiCapTxn?: number;
  emiCapAmount?: number;
  ptpCapTxn?: number;
  ptpCapAmount?: number;
}

export interface EodCards {
  totalAmount: number;
  capturedAmount: number;
  capturedTxn: number;
  successPercent: number;
  droppedTxn: number;
  droppedPercent: number;
  refundedTxn: number;
  refundedAmount: number;
  refundedPercent: number;
  totalTxn: number;
}

export interface EodPaymentMethod {
  payment_type: string;
  totalTxn: number;
  capturedTxn: number;
  totalAmount: number;
  capturedAmount: number;
  captureRate: number;
}

@Component({
  selector: 'app-enbd-eod',
  standalone: true,
  imports: [CommonModule, FormsModule, VmsSpinnerComponent, VmsToastComponent],
  templateUrl: './enbd-eod.component.html',
  styleUrls: ['./enbd-eod.component.scss'],
  providers: [DatePipe]
})
export class EnbdEodComponent implements OnInit, OnDestroy {
  private readonly apiService = inject(ApiService);
  private readonly cdr        = inject(ChangeDetectorRef);
  private readonly datePipe   = inject(DatePipe);

  /** Vepay brand logo (src/assets/images/vepaylogo.svg) inlined as a data URI so it
   * renders inside the print/PDF popup, which has no access to bundled assets. */
  private readonly vepayLogoDataUri = 'data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMTkyIiBoZWlnaHQ9IjEwNCIgdmlld0JveD0iMCAwIDE5MiAxMDQiIGZpbGw9Im5vbmUiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+CjxwYXRoIGQ9Ik0xNzAgODkuNjk1OEMxNjguMSA4OS42OTU4IDE2Ni4yIDg5LjY5NTggMTY0LjQgODkuNjk1OEMxNjQgODkuNjk1OCAxNjMuOCA4OS41OTY0IDE2My42IDg5LjA5OTJDMTYwLjcgODAuNjQ2NCAxNTcuNyA3Mi4yOTMxIDE1NC44IDYzLjg0MDNDMTUzLjggNjEuMTU1MyAxNTIuOSA1OC4zNzA5IDE1MS45IDU1LjY4NTlDMTUxLjcgNTUuMDg5MiAxNTEuNyA1NC44OTAzIDE1Mi41IDU0Ljg5MDNDMTU1LjkgNTQuODkwMyAxNTkuMyA1NC44OTAzIDE2Mi43IDU0Ljg5MDNDMTYzLjMgNTQuODkwMyAxNjMuNSA1NC45ODk3IDE2My43IDU1LjU4NjRDMTY2LjMgNjMuNzQwOCAxNjguOSA3MS45OTQ3IDE3MS41IDgwLjE0OTJDMTcxLjYgODAuNTQ3IDE3MS43IDgwLjg0NTMgMTcyLjMgODAuODQ1M0MxNzIuOSA4MC44NDUzIDE3MyA4MC40NDc1IDE3My4xIDgwLjA0OTdDMTc0LjcgNzMuOTgzNiAxNzYuNCA2Ny45MTc1IDE3OCA2MS44NTE0QzE3OC42IDU5LjY2MzYgMTc5LjIgNTcuNDc1OSAxNzkuOCA1NS4xODg2QzE3OS45IDU0Ljg5MDMgMTgwIDU0LjY5MTQgMTgwLjQgNTQuNjkxNEMxODQuMiA1NC42OTE0IDE4Ny45IDU0LjY5MTQgMTkxLjggNTQuNjkxNEMxOTEuMyA1Ni4yODI1IDE5MC45IDU3Ljg3MzYgMTkwLjQgNTkuMzY1M0MxODcuMyA2OS4zMDk3IDE4NC4zIDc5LjI1NDIgMTgxLjIgODkuMDk5MkMxODAuNCA5MS43ODQyIDE3OS43IDk0LjQ2OTIgMTc4LjYgOTYuOTU1M0MxNzcuNSA5OS40NDE0IDE3Ni4xIDEwMS40MyAxNzMuNCAxMDIuMzI1QzE3Mi4yIDEwMi43MjMgMTcxIDEwMi44MjMgMTY5LjggMTAyLjgyM0MxNjYuMiAxMDIuODIzIDE2Mi43IDEwMi44MjMgMTU5LjEgMTAyLjgyM0MxNTguNiAxMDIuODIzIDE1OC40IDEwMi43MjMgMTU4LjQgMTAyLjEyNkMxNTguNCA5OS41NDA4IDE1OC40IDk2Ljk1NTMgMTU4LjQgOTQuMzY5N0MxNTguNCA5My43NzMxIDE1OC42IDkzLjY3MzYgMTU5LjEgOTMuNjczNkMxNjAuOSA5My42NzM2IDE2Mi44IDkzLjY3MzYgMTY0LjYgOTMuNjczNkMxNjcuOCA5NC4xNzA4IDE2OSA5My4xNzY0IDE3MCA4OS42OTU4WiIgZmlsbD0iIzAxMjU1MyIvPgo8cGF0aCBkPSJNMTA5LjggNjguMDE3NEMxMDguNCA2MC4zNjAyIDEwMi42IDUzLjk5NTcgOTMuMiA1NC42OTE4Qzg5LjcgNTQuODkwNyA4Ni42IDU2LjI4MjkgODQuNSA1OS4zNjU3QzgzLjggNjAuMzYwMiA4My41IDYxLjQ1NDEgODMuMSA2Mi41NDc5QzgyLjkgNjMuMjQ0MSA4Mi4zIDYyLjk0NTcgODEuOSA2Mi44NDYzQzgxLjYgNjIuNzQ2OCA4MS43IDYyLjQ0ODUgODEuOCA2Mi4xNTAyQzgyLjMgNTkuOTYyNCA4Mi44IDU3Ljc3NDYgODMuMyA1NS40ODc0QzgzLjQgNTUuMTg5IDgzLjIgNTQuOTkwMiA4Mi45IDU0Ljk5MDJDNzkuOSA1NC45OTAyIDc2LjkgNTQuOTkwMiA3My45IDU0Ljk5MDJDNzMuNSA1NC45OTAyIDczLjEgNTUuMjg4NSA3My4xIDU1Ljc4NTdDNzMuMSA3MS4zOTg1IDczLjEgODcuMDExMyA3My4xIDEwMi41MjVDNzMuMSAxMDMuMTIxIDczLjIgMTAzLjMyIDc0IDEwMy4yMjFDNzcuMSAxMDMuMDIyIDgwLjEgMTAyLjkyMiA4My4yIDEwMy4yMjFDODQuMSAxMDMuMzIgODQuMyAxMDMuMTIxIDg0LjMgMTAyLjUyNUM4NC4zIDk4LjQ0NzQgODQuMyA5NC4zNzAyIDg0LjMgOTAuMTkzNUM4NC4zIDg5LjI5ODUgODQuMSA4Ny44MDY4IDgzLjggODYuOTExOEM4My4yIDg1LjIyMTMgODIuNCA4My41MzA3IDgxLjYgODEuODQwMkM4Mi45IDgxLjc0MDcgODIuOSA4MS43NDA3IDgzLjQgODIuODM0NkM4NC44IDg1LjgxNzkgODYuOCA4OC4zMDQxIDkwLjIgODkuNDk3NEM5Mi4xIDkwLjA5NDEgOTQgOTAuMTkzNSA5NiA5MC4wOTQxQzEwMS4yIDg5LjU5NjggMTA1LjEgODcuMjEwMiAxMDcuNyA4Mi43MzUyQzExMC4zIDc4LjE2MDcgMTEwLjcgNzMuMTg4NSAxMDkuOCA2OC4wMTc0Wk05OC44IDcyLjg5MDJDOTguNSA3OC42NTc5IDk1LjUgODEuNjQxMyA5MC45IDgxLjM0MjlDODcuOSA4MS4xNDQgODYgNzkuNDUzNSA4NC45IDc2Ljc2ODVDODQuMyA3NS4zNzYzIDg0LjEgNzMuNzg1MiA4NC4xIDcyLjI5MzVDODQuMSA3MC42MDI5IDg0LjQgNjguOTEyNCA4NS4yIDY3LjMyMTNDODYuNSA2NC43MzU3IDg4LjYgNjMuMzQzNSA5MS41IDYzLjM0MzVDOTUuMSA2My4zNDM1IDk3LjYgNjUuMzMyNCA5OC42IDY5LjMxMDJDOTguOCA3MC41MDM1IDk4LjkgNzEuNjk2OCA5OC44IDcyLjg5MDJaIiBmaWxsPSIjMDEyNTUzIi8+CjxwYXRoIGQ9Ik0xNTAuMiA4MS40NDE5QzE1MC4yIDgwLjg0NTIgMTUwLjEgODAuNjQ2MyAxNDkuNCA4MC42NDYzQzE0Ny43IDgwLjY0NjMgMTQ3LjIgODAuMDQ5NyAxNDcuMSA3OC4zNTkxQzE0Ny4xIDc3LjY2MyAxNDcuMSA3Ny4wNjYzIDE0Ny4xIDc2LjM3MDJDMTQ3LjEgNzIuODg5NyAxNDcuMiA2OS41MDg2IDE0NyA2Ni4wMjhDMTQ2LjcgNjEuMjU0NyAxNDQuMiA1Ny45NzMgMTM5LjggNTYuMDgzNUMxMzYuMSA1NC41OTE5IDEzMi4yIDU0LjM5MyAxMjguMyA1NC42OTEzQzEyNS43IDU0Ljg5MDIgMTIzLjEgNTUuNDg2OSAxMjAuNyA1Ni42ODAyQzExNy4yIDU4LjQ3MDIgMTE1IDYxLjE1NTIgMTE0LjQgNjUuMDMzNkMxMTQuMyA2NS41MzA4IDExNC4yIDY1LjkyODUgMTE1IDY1LjkyODVDMTE4LjIgNjYuMDI4IDEyMS4zIDY2LjIyNjkgMTI0LjUgNjYuNDI1OEMxMjQuOSA2Ni40MjU4IDEyNSA2Ni40MjU4IDEyNS4xIDY1LjkyODVDMTI1LjQgNjQuNzM1MiAxMjYuMSA2My43NDA4IDEyNy4yIDYzLjE0NDFDMTI5LjQgNjEuOTUwOCAxMzEuNyA2MS45NTA4IDEzMy45IDYzLjA0NDdDMTM1LjYgNjMuODQwMiAxMzYuMiA2NS4yMzI0IDEzNi4xIDY3LjAyMjRDMTM2LjEgNjcuMzIwOCAxMzYgNjcuNTE5NyAxMzUuNyA2Ny41MTk3QzEzMi42IDY3LjkxNzQgMTI5LjUgNjguMTE2MyAxMjYuNSA2OC43MTNDMTIzLjkgNjkuMjEwMiAxMjEuMyA2OS44MDY5IDExOC45IDcxLjA5OTdDMTE1LjQgNzIuOTg5MSAxMTMuNiA3NS44NzMgMTEzLjYgNzkuNzUxM0MxMTMuNiA4My41MzAyIDExNS4yIDg2LjUxMzYgMTE4LjYgODguMjA0MUMxMjIuNiA5MC4yOTI0IDEyNi45IDkwLjU5MDggMTMxLjIgODkuMjk4QzEzNC42IDg4LjMwMzUgMTM2LjkgODUuODE3NCAxMzguNiA4Mi44MzQxQzEzOSA4Mi4wMzg1IDEzOS41IDgxLjY0MDggMTQwLjQgODEuOTM5MUMxNDAuMSA4Mi44MzQxIDEzOS43IDgzLjcyOTEgMTM5LjQgODQuNjI0MUMxMzguNyA4Ni45MTEzIDEzOS42IDg4LjYwMTkgMTQxLjkgODkuMTk4NkMxNDIuNiA4OS4zOTc0IDE0My4zIDg5LjQ5NjkgMTQ0IDg5LjQ5NjlDMTQ1LjggODkuNDk2OSAxNDcuNyA4OS40OTY5IDE0OS41IDg5LjQ5NjlDMTUwLjEgODkuNDk2OSAxNTAuMiA4OS4yOTggMTUwLjIgODguODAwOEMxNTAuMiA4Ni41MTM1IDE1MC4yIDg0LjAyNzQgMTUwLjIgODEuNDQxOVpNMTMxLjYgODIuMTM4QzEzMC44IDgyLjQzNjMgMTMwIDgyLjUzNTggMTI5LjEgODIuNTM1OEMxMjguNCA4Mi41MzU4IDEyNy42IDgyLjQzNjMgMTI2LjkgODIuMTM4QzEyNS43IDgxLjY0MDggMTI0LjkgODAuNzQ1OCAxMjQuOCA3OS40NTNDMTI0LjcgNzguMDYwOCAxMjUuMiA3Ny4wNjYzIDEyNi40IDc2LjI3MDhDMTI3LjcgNzUuNDc1MiAxMjkuMiA3NS4xNzY5IDEzMC42IDc0Ljk3OEMxMzIuMyA3NC43NzkxIDEzMy45IDc0LjU4MDIgMTM1LjYgNzQuMzgxM0MxMzUuOSA3NC4zODEzIDEzNi4xIDc0LjI4MTkgMTM2LjEgNzQuNjc5N0MxMzYuNCA3OC4xNjAyIDEzNC44IDgxLjE0MzUgMTMxLjYgODIuMTM4WiIgZmlsbD0iIzAxMjU1MyIvPgo8cGF0aCBkPSJNMC40MDAwMjQgNTQuNzkxM0MwLjQwMDAyNCA1NC40OTMgMC42MDAwMjMgNTQuMzkzNiAxLjAwMDAyIDU0LjM5MzZIOS43MDAwMkMxMCA1NC4zOTM2IDEwLjMgNTQuNDkzIDEwLjUgNTQuNTkyNEMxMC43IDU0LjY5MTkgMTAuOCA1NC45OTAyIDExIDU1LjI4ODVMMTUuMiA2OC4xMTY5QzE1LjMgNjguNDE1MiAxNS41IDY4LjYxNDEgMTUuNyA2OC43MTM1QzE1LjkgNjguNzEzNSAxNi4xIDY4LjUxNDcgMTYuMiA2OC4xMTY5TDIwLjUgNTUuMzg4QzIwLjcgNTUuMDg5NyAyMC44IDU0Ljc5MTMgMjEgNTQuNjkxOUMyMS4yIDU0LjU5MjQgMjEuNCA1NC40OTMgMjEuOCA1NC40OTNIMzAuNUMzMC45IDU0LjQ5MyAzMS4xIDU0LjU5MjQgMzEuMSA1NC44OTA4QzMxLjEgNTQuOTkwMiAzMS4xIDU1LjE4OTEgMzEgNTUuMzg4TDE3LjEgODguOTAwOEMxNi44IDg5LjY5NjMgMTYuMiA4OS45OTQ3IDE1LjYgODkuOTk0N0MxNS4xIDg5Ljk5NDcgMTQuNSA4OS42OTYzIDE0LjIgODguOTAwOEwwLjUwMDAyMyA1NS4xODkxQzAuNDAwMDIzIDU1LjA4OTcgMC40MDAwMjQgNTQuODkwOCAwLjQwMDAyNCA1NC43OTEzWk00OS42IDU0LjM5MzZDNDcuMSA1NC4zOTM2IDQ0LjggNTQuNzkxMyA0Mi44IDU1LjQ4NzRDNDAuOCA1Ni4xODM1IDM5LjIgNTcuMTc4IDM3LjkgNTguMjcxOUMzNi42IDU5LjQ2NTIgMzUuNiA2MC44NTc0IDM0LjcgNjIuNDQ4NUMzMy45IDY0LjAzOTcgMzMuMiA2NS43MzAyIDMyLjkgNjcuNDIwOEMzMi42IDY5LjExMTMgMzIuNCA3MS4wMDA4IDMyLjQgNzIuODkwMkMzMi40IDc4LjA2MTMgMzMuOSA4Mi4yMzggMzcgODUuNDIwMkM0MCA4OC41MDMgNDQuMyA5MC4wOTQxIDQ5LjkgOTAuMDk0MUM1My45IDkwLjA5NDEgNTguMiA4OS4xOTkxIDYyLjkgODcuMzA5N0w2MC45IDgwLjU0NzRDNTYuOSA4MS43NDA4IDUzLjUgODIuMjM4IDUwLjYgODIuMjM4QzQ4LjEgODIuMjM4IDQ2LjIgODEuNjQxMyA0NC45IDgwLjY0NjlDNDMuNiA3OS42NTI0IDQyLjggNzcuODYyNCA0Mi41IDc1LjM3NjNMNjQuOSA3NC45Nzg2QzY1LjEgNzMuODg0NyA2NS4yIDcyLjM5MyA2NS4yIDcwLjUwMzZDNjUuMSA1OS43NjM2IDYwIDU0LjM5MzYgNDkuNiA1NC4zOTM2Wk01NC4yIDYzLjM0MzZDNTUuMSA2NC40Mzc0IDU1LjYgNjUuNzMwMiA1NS42IDY3LjQyMDhDNTUuNiA2Ny41MjAyIDU1LjYgNjcuODE4NiA1NS42IDY4LjAxNzRDNTUuNiA2OC4zMTU4IDU1LjYgNjguNTE0NyA1NS42IDY4LjcxMzVMNDIuNCA2OC45MTI0QzQyLjcgNjYuMzI2OSA0My41IDY0LjQzNzQgNDQuOCA2My4zNDM2QzQ2IDYyLjI0OTcgNDcuOCA2MS42NTMgNTAuMSA2MS42NTNDNTEuOSA2MS43NTI0IDUzLjMgNjIuMjQ5NyA1NC4yIDYzLjM0MzZaIiBmaWxsPSJ1cmwoI3BhaW50MF9saW5lYXJfMzc2XzMpIi8+CjxwYXRoIGQ9Ik0xMzMuMSAzNi45OTA1TDE1MS45IDI2LjI1MDVDMTUyLjUgMjUuOTUyMSAxNTIuMiAyNC43NTg4IDE1MS41IDI0Ljc1ODhIMTI2LjRDMTI1LjkgMjQuNzU4OCAxMjUuNiAyNS4yNTYgMTI1LjggMjUuNzUzMkwxMzIuMiAzNi43OTE2QzEzMi40IDM3LjA4OTkgMTMyLjggMzcuMTg5MyAxMzMuMSAzNi45OTA1WiIgZmlsbD0idXJsKCNwYWludDFfbGluZWFyXzM3Nl8zKSIvPgo8cGF0aCBkPSJNMTEyLjcgNDguNzI0NEwxMzEuNyAzNy44ODVDMTMyIDM3LjY4NjEgMTMyLjEgMzcuMjg4MyAxMzEuOSAzNi45OUwxMjUuNSAyNS45NTE3QzEyNS4zIDI1LjU1MzkgMTI0LjYgMjUuNTUzOSAxMjQuNCAyNS45NTE3TDExMS44IDQ3LjgyOTRDMTExLjUgNDguNDI2MSAxMTIuMSA0OS4wMjI4IDExMi43IDQ4LjcyNDRaIiBmaWxsPSJ1cmwoI3BhaW50Ml9saW5lYXJfMzc2XzMpIi8+CjxwYXRoIGQ9Ik0xMzMuMSAxMi4xMjg5TDE1MS45IDIyLjg2ODlDMTUyLjUgMjMuMTY3MiAxNTIuMiAyNC4zNjA1IDE1MS41IDI0LjM2MDVIMTI2LjRDMTI1LjkgMjQuMzYwNSAxMjUuNiAyMy44NjMzIDEyNS44IDIzLjM2NjFMMTMyLjIgMTIuMzI3OEMxMzIuNCAxMi4wMjk0IDEzMi44IDExLjkzIDEzMy4xIDEyLjEyODlaIiBmaWxsPSJ1cmwoI3BhaW50M19saW5lYXJfMzc2XzMpIi8+CjxwYXRoIGQ9Ik0xMTIuNyAwLjM5NDc4MkwxMzEuNyAxMS4yMzQyQzEzMiAxMS40MzMxIDEzMi4xIDExLjgzMDkgMTMxLjkgMTIuMTI5MkwxMjUuNSAyMy4xNjc2QzEyNS4zIDIzLjU2NTMgMTI0LjYgMjMuNTY1MyAxMjQuNCAyMy4xNjc2TDExMS44IDEuMjg5NzhDMTExLjUgMC42OTMxMTcgMTEyLjEgMC4wOTY0NDg4IDExMi43IDAuMzk0NzgyWiIgZmlsbD0idXJsKCNwYWludDRfbGluZWFyXzM3Nl8zKSIvPgo8ZGVmcz4KPGxpbmVhckdyYWRpZW50IGlkPSJwYWludDBfbGluZWFyXzM3Nl8zIiB4MT0iMC4zNzkxMjQiIHkxPSI3Mi4yMTgxIiB4Mj0iNjUuMTI3OCIgeTI9IjcyLjIxODEiIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIj4KPHN0b3Agc3RvcC1jb2xvcj0iIzFFQ0VGQyIvPgo8c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiMwMDAwRkMiLz4KPC9saW5lYXJHcmFkaWVudD4KPGxpbmVhckdyYWRpZW50IGlkPSJwYWludDFfbGluZWFyXzM3Nl8zIiB4MT0iMTI5LjUxMSIgeTE9IjMyLjA4NDgiIHgyPSIxNDcuODg2IiB5Mj0iMTkuMjIzNCIgZ3JhZGllbnRVbml0cz0idXNlclNwYWNlT25Vc2UiPgo8c3RvcCBvZmZzZXQ9IjAuMDI4MDA5MSIgc3RvcC1jb2xvcj0iIzAyMEJGQyIvPgo8c3RvcCBvZmZzZXQ9IjAuNzExOCIgc3RvcC1jb2xvcj0iIzFFQ0VGQyIvPgo8L2xpbmVhckdyYWRpZW50Pgo8bGluZWFyR3JhZGllbnQgaWQ9InBhaW50Ml9saW5lYXJfMzc2XzMiIHgxPSIxMjguMzkxIiB5MT0iMzEuNTkyNiIgeDI9IjEwOC4yNjEiIHkyPSI0NC42MzMiIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIj4KPHN0b3Agc3RvcC1jb2xvcj0iIzFFQ0VGQyIvPgo8c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiMwMDAwRkMiLz4KPC9saW5lYXJHcmFkaWVudD4KPGxpbmVhckdyYWRpZW50IGlkPSJwYWludDNfbGluZWFyXzM3Nl8zIiB4MT0iMTI5LjUxMSIgeTE9IjE3LjA1OTQiIHgyPSIxNDcuODg2IiB5Mj0iMjkuOTIwNyIgZ3JhZGllbnRVbml0cz0idXNlclNwYWNlT25Vc2UiPgo8c3RvcCBvZmZzZXQ9IjAuMDI4MDA5NCIgc3RvcC1jb2xvcj0iIzAyMEJGQyIvPgo8c3RvcCBvZmZzZXQ9IjAuNzExOCIgc3RvcC1jb2xvcj0iIzFFQ0VGQyIvPgo8L2xpbmVhckdyYWRpZW50Pgo8bGluZWFyR3JhZGllbnQgaWQ9InBhaW50NF9saW5lYXJfMzc2XzMiIHgxPSIxMjguMzkxIiB5MT0iMTcuNTUxNSIgeDI9IjEwOC4yNjEiIHkyPSI0LjUxMTIiIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIj4KPHN0b3Agb2Zmc2V0PSIyLjcxNzE3ZS0wNyIgc3RvcC1jb2xvcj0iIzFFQ0VGQyIvPgo8c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiMwMDAwRkMiLz4KPC9saW5lYXJHcmFkaWVudD4KPC9kZWZzPgo8L3N2Zz4K';
  private readonly destroy$   = new Subject<void>();

  readonly API_URL = environment.apiUrl;

  // State
  isLoading  = false;
  hasFetched = false;

  // Data
  cards: EodCards = { totalAmount: 0, capturedAmount: 0, capturedTxn: 0, successPercent: 0, droppedTxn: 0, droppedPercent: 0, refundedTxn: 0, refundedAmount: 0, refundedPercent: 0, totalTxn: 0 };
  rows:   EodRow[]          = [];
  grandTotal: EodRow | null = null;
  paymentMethods: EodPaymentMethod[] = [];

  // Current filters from parent view.component
  private currentFilters: any = {};

  // Toast
  showToast    = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'info';

  // ── Lifecycle ───────────────────────────────────────────────────────────
  ngOnInit(): void {
    window.addEventListener('applyReportFilters', this.onApplyFilters);
    window.addEventListener('resetReportFilters', this.onResetFilters);

    // Restore cached filters
    const stored = localStorage.getItem('reportFilters');
    if (stored) {
      try {
        const parsed = JSON.parse(stored);
        if (!parsed.reportType || parsed.reportType === 'enbd-eod') {
          this.currentFilters = parsed;
        }
      } catch (_) {}
    }

    // Auto-fetch on mount with defaults (today)
    this.fetchReport();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
    window.removeEventListener('applyReportFilters', this.onApplyFilters);
    window.removeEventListener('resetReportFilters', this.onResetFilters);
  }

  // ── Parent filter events ────────────────────────────────────────────────
  private onApplyFilters = (e: any): void => {
    const detail = e.detail || {};
    if (detail.reportType && detail.reportType !== 'enbd-eod') return;
    this.currentFilters = detail;
    this.fetchReport();
  };

  private onResetFilters = (e: any): void => {
    const detail = e?.detail || {};
    if (detail.reportType && detail.reportType !== 'enbd-eod') return;
    this.currentFilters = {};
    this.hasFetched = false;
    this.rows = [];
    this.grandTotal = null;
    this.paymentMethods = [];
    this.cards = { totalAmount: 0, capturedAmount: 0, capturedTxn: 0, successPercent: 0, droppedTxn: 0, droppedPercent: 0, refundedTxn: 0, refundedAmount: 0, refundedPercent: 0, totalTxn: 0 };
    this.cdr.detectChanges();
  };

  // ── Fetch ───────────────────────────────────────────────────────────────
  fetchReport(): void {
    if (this.isLoading) return;

    this.isLoading  = true;
    this.hasFetched = false;
    this.cdr.detectChanges();

    const params: string[] = [];
    const f = this.currentFilters;
    if (f.from_date) params.push(`from_date=${f.from_date}`);
    if (f.to_date)   params.push(`to_date=${f.to_date}`);
    const qs = params.length ? `?${params.join('&')}` : '';

    // Use fetch() with credentials — same pattern as the old /base/eod-report.
    // ApiService.get() goes through the encryption interceptor which breaks plain GET.
    fetch(`${this.API_URL}/reports/view/enbd-eod${qs}`, {
      method: 'GET',
      credentials: 'include'
    })
      .then(r => r.json())
      .then((res: any) => {
        if (res?.status && res?.data) {
          this.cards          = res.data.cards;
          this.rows           = res.data.rows || [];
          this.paymentMethods = res.data.paymentMethods || [];
          this.computeGrandTotal();
        } else {
          this.rows = []; this.grandTotal = null; this.paymentMethods = [];
          this.cards = { totalAmount: 0, capturedAmount: 0, capturedTxn: 0, successPercent: 0, droppedTxn: 0, droppedPercent: 0, refundedTxn: 0, refundedAmount: 0, refundedPercent: 0, totalTxn: 0 };
        }
        this.hasFetched = true;
        this.isLoading  = false;
        this.cdr.detectChanges();
      })
      .catch(() => {
        this.showToastMsg('Failed to fetch EOD report data.', 'error');
        this.isLoading  = false;
        this.hasFetched = true;
        this.cdr.detectChanges();
      });
  }

  // ── Grand Total ──────────────────────────────────────────────────────────
  computeGrandTotal(): void {
    if (!this.rows.length) { this.grandTotal = null; return; }
    const gt: EodRow = {
      api_key: '', terminal_name: 'GRAND TOTAL',
      cashAmount: 0, cashTxn: 0, cashPtsAmount: 0, cashPtsTxn: 0,
      pointsAmount: 0, pointsTxn: 0, emiAmount: 0, emiTxn: 0, ptpAmount: 0, ptpTxn: 0,
      cashCapTxn: 0, cashCapAmount: 0, cashPtsCapTxn: 0, cashPtsCapAmount: 0,
      pointsCapTxn: 0, pointsCapAmount: 0, emiCapTxn: 0, emiCapAmount: 0,
      ptpCapTxn: 0, ptpCapAmount: 0,
      totalAmount: 0, capturedAmount: 0, successPercent: 0, totalTxn: 0, capturedTxn: 0
    } as EodRow;
    for (const r of this.rows) {
      gt.cashAmount     += r.cashAmount || 0;
      gt.cashTxn        += r.cashTxn || 0;
      gt.cashPtsAmount  += r.cashPtsAmount || 0;
      gt.cashPtsTxn     += r.cashPtsTxn || 0;
      gt.pointsAmount   += r.pointsAmount || 0;
      gt.pointsTxn      += r.pointsTxn || 0;
      gt.emiAmount      += r.emiAmount || 0;
      gt.emiTxn         += r.emiTxn || 0;
      gt.ptpAmount      += r.ptpAmount || 0;
      gt.ptpTxn         += r.ptpTxn || 0;
      gt.cashCapTxn      = (gt.cashCapTxn || 0) + (r.cashCapTxn || 0);
      gt.cashCapAmount   = (gt.cashCapAmount || 0) + (r.cashCapAmount || 0);
      gt.cashPtsCapTxn   = (gt.cashPtsCapTxn || 0) + (r.cashPtsCapTxn || 0);
      gt.cashPtsCapAmount = (gt.cashPtsCapAmount || 0) + (r.cashPtsCapAmount || 0);
      gt.pointsCapTxn    = (gt.pointsCapTxn || 0) + (r.pointsCapTxn || 0);
      gt.pointsCapAmount = (gt.pointsCapAmount || 0) + (r.pointsCapAmount || 0);
      gt.emiCapTxn       = (gt.emiCapTxn || 0) + (r.emiCapTxn || 0);
      gt.emiCapAmount    = (gt.emiCapAmount || 0) + (r.emiCapAmount || 0);
      gt.ptpCapTxn       = (gt.ptpCapTxn || 0) + (r.ptpCapTxn || 0);
      gt.ptpCapAmount    = (gt.ptpCapAmount || 0) + (r.ptpCapAmount || 0);
      gt.totalAmount    += r.totalAmount;
      gt.capturedAmount += r.capturedAmount;
      gt.totalTxn       += r.totalTxn;
      gt.capturedTxn    += r.capturedTxn;
    }
    gt.successPercent = gt.totalTxn > 0 ? +((gt.capturedTxn / gt.totalTxn) * 100).toFixed(1) : 0;
    this.grandTotal = gt;
  }

  // ── PDF helpers ──────────────────────────────────────────────────────────
  /** Escape HTML to prevent XSS in the generated print document. */
  private escapeHtml(value: string): string {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /** Capture-rate colour used across the PDF export, mirroring getSuccessClass thresholds. */
  private pdfRateColor(percent: number): string {
    // >60% green, 50-60% amber, <50% red
    if (percent > 60) return '#16a34a';
    if (percent >= 50) return '#d97706';
    return '#dc2626';
  }

  /** Payments Breakdown cards for the PDF, matching the on-screen bar. */
  private buildPmMixHtml(row: EodRow): string {
    const textColor = '#0f172a';
    const subColor  = '#0f172a';
    const chipBg    = '#f8fafc';
    const borderCol = '#6366f1';
    const shadow    = '0 1px 3px rgba(15,23,42,0.12)';
    const segAccent = '#6366f1';

    const methods: { key: string; label: string; txn: number; amount: number }[] = [
      { key: 'cash',    label: 'Cash',        txn: row.cashCapTxn    || 0, amount: row.cashCapAmount    || 0 },
      { key: 'cashPts', label: 'Cash+Points', txn: row.cashPtsCapTxn || 0, amount: row.cashPtsCapAmount || 0 },
      { key: 'points',  label: 'Points',      txn: row.pointsCapTxn  || 0, amount: row.pointsCapAmount  || 0 },
      { key: 'emi',     label: 'EMI',         txn: row.emiCapTxn     || 0, amount: row.emiCapAmount     || 0 },
      { key: 'ptp',     label: 'EPP',         txn: row.ptpCapTxn     || 0, amount: row.ptpCapAmount     || 0 }
    ];

    const segs = methods
      .filter(m => m.txn > 0)
      .map(m =>
        `<span class="pm-seg" style="color:${textColor};background:${chipBg};border:1px solid ${borderCol};border-left:3px solid ${segAccent};box-shadow:${shadow};">`
        + `<span class="pm-seg-head"><span class="pm-seg-dot" style="background:${segAccent}"></span>${m.label} ${this.getTerminalPmPercent(row, m.key)}%</span>`
        + `<small style="color:${subColor}">${m.txn} txn &middot; AED ${this.formatAmount(m.amount)}</small></span>`
      );

    return `<span class="pm-mix-bar">${segs.join('')}</span>`;
  }

  /**
   * One terminal card for the PDF: name plus the four metrics on a single line,
   * with the Payments Breakdown cards spanning the card width underneath.
   */
  private buildTerminalCardHtml(row: EodRow, isGrandTotal = false, index = 0): string {
    const esc = (v: string | number) => this.escapeHtml(String(v));
    const rate = this.pdfRateColor(row.successPercent);

    const classes = ['tcard'];
    if (isGrandTotal) classes.push('gt');
    else if (row.totalTxn === 0) classes.push('zero');

    const capColor    = isGrandTotal ? '#b45309' : rate;
    const amountColor = isGrandTotal ? '#b45309' : '#1a2b4a';
    const rateColor   = isGrandTotal ? '#1a2b4a' : rate;

    const bgStyle    = isGrandTotal
      ? ' style="background:linear-gradient(135deg,#eef2ff 0%,#e0e7ff 55%,#c7d2fe 100%);border:1.6px solid #6366f1;border-left:6px solid #4338ca;box-shadow:0 0 0 2px rgba(99,102,241,0.18),0 4px 12px rgba(67,56,202,0.28)"'
      : ` style="background:${this.getTerminalBg(index)};border-left:5px solid ${this.getTerminalBorder(index)}"`;
    const trackColor = isGrandTotal ? 'rgba(99,102,241,0.18)' : '#e5e7eb';
    const fillColor  = isGrandTotal ? '#b45309' : rate;

    const amountHtml = row.capturedAmount > 0 ? esc(this.formatAmount(row.capturedAmount)) : '&mdash;';
    const name = isGrandTotal ? '<span class="gt-badge">TOTAL</span>Grand Total' : esc(row.terminal_name);

    return `
    <div class="${classes.join(' ')}"${bgStyle}>
      <div class="tc-top">
        <div class="tc-name">${name}</div>
        <div class="tc-metrics">
          <div class="tc-stat">
            <span class="tc-lbl">ATM TXNS</span>
            <span class="tc-val">${row.totalTxn.toLocaleString()}</span>
            <span class="tc-sub">${row.totalTxn.toLocaleString()} txns</span>
          </div>
          <div class="tc-stat">
            <span class="tc-lbl">CAP TXNS</span>
            <span class="tc-val" style="color:${capColor}">${row.capturedTxn.toLocaleString()}</span>
            <span class="tc-sub">${row.capturedTxn.toLocaleString()} of ${row.totalTxn.toLocaleString()}</span>
          </div>
          <div class="tc-stat">
            <span class="tc-lbl">AED CAPTURED</span>
            <span class="tc-val" style="color:${amountColor}">${amountHtml}</span>
            <span class="tc-sub">AED ${esc(this.formatAmount(row.capturedAmount))}</span>
          </div>
          <div class="tc-stat rate-stat">
            <span class="tc-lbl">CAPTURE RATE</span>
            <span class="rate-mini">
              <span class="rate-mini-track" style="background:${trackColor}"><span class="rate-mini-fill" style="width:${row.successPercent}%;background:${fillColor}"></span></span>
              <span class="rate-mini-val" style="color:${rateColor}">${row.successPercent}%</span>
            </span>
          </div>
        </div>
        <div class="tc-mix">
          ${this.buildPmMixHtml(row)}
        </div>
      </div>
    </div>`;
  }

  // ── PDF Download ─────────────────────────────────────────────────────────
  downloadPdf(): void {
    if (!this.rows.length) { this.showToastMsg('No data to download.', 'warning'); return; }

    const esc = (v: string | number) => this.escapeHtml(String(v));
    const fmt = (v: number) => this.formatAmount(v);
    const rateColor = (p: number) => this.pdfRateColor(p);

    const f = this.currentFilters;
    const from  = f.from_date || this.datePipe.transform(new Date(), 'yyyy-MM-dd') || '';
    const to    = f.to_date   || this.datePipe.transform(new Date(), 'yyyy-MM-dd') || '';
    const fromL = this.datePipe.transform(from, 'dd MMM yyyy') || from;
    const toL   = this.datePipe.transform(to,   'dd MMM yyyy') || to;
    const dateRange = fromL === toL ? fromL : `${fromL} \u2013 ${toL}`;

    // ---- Breakdown cards: one card per terminal, same as the screen layout ----
    const terminalCards = this.rows.map((r, i) => this.buildTerminalCardHtml(r, false, i)).join('');
    const gtCard = this.grandTotal ? this.buildTerminalCardHtml(this.grandTotal, true) : '';

    const pmItems = this.paymentMethods.map(pm => {
      const label = this.getPaymentMethodLabel(pm.payment_type);
      const color = this.getPaymentMethodColor(pm.payment_type);
      const rc    = rateColor(pm.captureRate);
      const barBg = pm.captureRate === 0 ? '#e5e7eb' : color;
      return `
      <div class="pm-item">
        <div class="pm-row-top">
          <span class="pm-dot" style="background:${esc(color)}"></span>
          <span class="pm-label">${esc(label)}</span>
          <span class="pm-frac">${pm.capturedTxn}/${pm.totalTxn}</span>
          <span class="pm-rate" style="color:${rc}">${pm.captureRate}%</span>
        </div>
        <div class="pm-bar-track"><div class="pm-bar-fill" style="width:${pm.captureRate}%;background:${barBg}"></div></div>
        <div class="pm-sub">AED ${esc(fmt(pm.totalAmount))} attempted &middot; AED ${esc(fmt(pm.capturedAmount))} captured</div>
      </div>`;
    }).join('');

    const emiAlertHtml = this.emiAlert ? `
    <div class="emi-alert">
      <div class="emi-alert-title">&#9888; EMI FAILURE ALERT</div>
      <div class="emi-alert-body">${this.emiAlert.totalTxn} EMI txns &middot; AED ${esc(fmt(this.emiAlert.totalAmount))} &middot; ${this.emiAlert.captureRate}% capture</div>
    </div>` : '';

    const volByValue = this.cards.totalAmount > 0 ? ((this.cards.capturedAmount / this.cards.totalAmount) * 100).toFixed(1) : '0.0';

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"/>
  <title>EOD Settlement Report \u2013 ${esc(dateRange)}</title>
  <style>
    @page { size: 1400px 900px; margin: 8mm 10mm; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { overflow: hidden; }
    /* Deterministic font stack — see eod-report.component.ts / the scheduler PDF.
       'Liberation Sans' is metric-compatible with Arial and present on Linux. */
    body { font-family: 'Liberation Sans', Arial, 'DejaVu Sans', Helvetica, sans-serif;
      text-rendering: geometricPrecision; -webkit-font-smoothing: antialiased;
      font-size: 10px; color: #111827; background: #fff;
      width: 1324px; height: 836px; overflow: hidden; }
    /* Design width is intentionally NARROWER than the 1324px page so fitAndPrint()
       can scale the report UP until it fills the full page width. A root fixed at
       the page width would pin the scale at 1.0 and leave the right side empty. */
    #report-root { transform-origin: top left; width: 1000px; }

    .report-header { display: flex; justify-content: space-between; align-items: center;
      padding-bottom: 6px; border-bottom: 2px solid #1a2b4a; margin-bottom: 8px; }
    .brand-logo { height: 52px; width: auto; display: block; }
    .report-meta { text-align: right; }
    .report-meta .r-title { font-size: 14px; font-weight: 700; color: #1a2b4a; }
    .report-meta .r-sub { font-size: 11px; font-weight: 700; color: #334155; margin-top: 3px; }

    /* ---- Top summary cards, four across ---- */
    .top-cards { display: flex; gap: 6px; margin-bottom: 6px; }
    .top-cards .card { flex: 1; min-width: 0; }

    /* ---- Main section: breakdown cards left, PM capture rate right ---- */
    /* stretch (not flex-start) so the right column grows to the same height as the
       MERCHANT CAPTURE BREAKDOWN table. With few terminals the table is short, but
       the PAYMENT METHOD panel + donut still extend to match it instead of stopping
       early. */
    .main-section { display: flex; gap: 8px; align-items: stretch; }
    .col-left { flex: 1; min-width: 0; }
    /* Percentage (not a fixed px) so the PAYMENT METHOD panel + donut stay wide
       no matter what design width the width-driven fit settles on. */
    .col-pm { width: 19%; flex-shrink: 0; display: flex; flex-direction: column; }
    /* Fill the stretched column so the panel is as tall as the table beside it. */
    .col-pm .pm-panel { flex: 1; display: flex; flex-direction: column; }
    .col-pm .pm-list { flex: 1; }

    .panel { border: 1px solid #e5e7eb; border-radius: 6px; overflow: hidden; }
    /* Table title — sized so it stays legible without zooming into the PDF. */
    .panel-hdr { background: #eef2f7; padding: 8px 14px; font-size: 23px; font-weight: 800;
      color: #1a2b4a; letter-spacing: 0.3px; text-transform: uppercase; border-bottom: 1px solid #e5e7eb; }

    /* ---- Terminal cards ---- */
    .tcards { padding: 6px; display: flex; flex-direction: column; gap: 9px; }
    .tcard { border: 1.2px solid #cbd5e1; border-radius: 6px; padding: 9px 12px; page-break-inside: avoid; box-shadow: 0 1px 3px rgba(15,23,42,0.12); }
    .tcard.zero { }
    .tcard.gt { position: relative; background: linear-gradient(135deg, #eef2ff 0%, #e0e7ff 55%, #c7d2fe 100%);
      border: 1.6px solid #6366f1; border-left: 6px solid #4338ca; border-radius: 8px; padding: 6px 10px 5px;
      box-shadow: 0 0 0 2px rgba(99,102,241,0.18), 0 4px 12px rgba(67,56,202,0.28); overflow: hidden; }
    .tcard.gt::before { content: ''; position: absolute; top: 0; left: 0; right: 0; height: 3px;
      background: linear-gradient(90deg, #4338ca 0%, #6366f1 50%, #818cf8 100%); }
    .gt-badge { display: inline-block; background: linear-gradient(135deg, #4338ca 0%, #6366f1 100%); color: #fff;
      font-size: 8.5px; font-weight: 800; letter-spacing: 0.6px; padding: 2px 5px; border-radius: 4px; margin-right: 5px;
      vertical-align: middle; box-shadow: 0 1px 2px rgba(67,56,202,0.4); text-transform: uppercase; }
    /* Name in column 1; metrics and mix bar share column 2 so the Payments
       Breakdown cards line up under the metrics. */
    .tc-top { display: grid; grid-template-columns: 210px minmax(0, 1fr); align-items: center; column-gap: 14px; row-gap: 2px; }
    .tc-name { grid-column: 1; grid-row: 1; font-size: 23px; font-weight: 800; color: #111827; }
    .tcard.gt .tc-name { color: #312e81; font-size: 26px; font-weight: 800; letter-spacing: 0.3px; text-shadow: 0 1px 0 rgba(255,255,255,0.6); }
    .tc-metrics { grid-column: 2; grid-row: 1; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); align-items: center; gap: 14px; }
    /* Payments Breakdown band. The heading was removed; the dashed divider alone
       separates it from the metrics row. */
    .tc-mix { grid-column: 1 / -1; grid-row: 2; margin-top: 1px; padding: 3px 0 0; border-top: 1px dashed rgba(15,23,42,0.15); background: transparent; }
    .tcard.gt .tc-mix { border-top-color: rgba(99,102,241,0.25); }
    .tc-stat { min-width: 0; text-align: center; }
    /* Column headers */
    .tc-lbl { display: block; font-size: 17px; font-weight: 800; letter-spacing: 0.3px; color: #334155; }
    .tcard.gt .tc-lbl { color: #334155; }
    /* Row data */
    .tc-val { display: block; font-size: 23px; font-weight: 800; color: #0f172a; white-space: nowrap; }
    .tcard.gt .tc-val { color: #312e81; font-weight: 800; }
    .tc-sub { display: block; font-size: 15px; font-weight: 700; color: #334155; white-space: nowrap; margin-top: 1px; }
    .tcard.gt .tc-sub { color: #312e81; }
    .rate-mini { display: flex; align-items: center; justify-content: center; gap: 5px; }
    .rate-mini-track { flex: 1; min-width: 0; max-width: 85px; height: 9px; background: #e5e7eb; border-radius: 5px; overflow: hidden; }
    .rate-mini-fill  { display: block; height: 100%; border-radius: 5px; }
    .rate-mini-val   { font-size: 20px; font-weight: 800; white-space: nowrap; }

    /* Payments Breakdown cards, aligned under the metrics */
    .pm-mix-bar { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 5px; width: 100%; }
    .pm-seg { min-width: 0; padding: 4px 6px; text-align: left; border-radius: 5px;
      font-size: 15px; font-weight: 800; color: #0f172a; line-height: 1.3; overflow: hidden; }
    .pm-seg-head { display: flex; align-items: center; gap: 5px; white-space: nowrap; }
    .pm-seg-dot { display: inline-block; width: 11px; height: 11px; border-radius: 50%; flex-shrink: 0; }
    .pm-seg small { display: block; margin-top: 2px; padding-left: 5px; font-size: 16px; font-weight: 800; opacity: 1; white-space: nowrap; }

    .pm-panel { border: 1px solid #e5e7eb; border-radius: 6px; overflow: hidden; }
    .pm-panel-hdr { background: #eef2f7; padding: 6px 10px; font-size: 11px; font-weight: 800;
      color: #1a2b4a; letter-spacing: 0.3px; text-transform: uppercase; border-bottom: 1px solid #e5e7eb; }
    .pm-list { padding: 8px 12px; display: flex; flex-direction: column; gap: 9px; }
    .pm-row-top { display: flex; align-items: center; gap: 7px; margin-bottom: 4px; }
    .pm-dot   { display: inline-block; width: 11px; height: 11px; border-radius: 50%; flex-shrink: 0; }
    .pm-label { flex: 1; font-size: 14px; font-weight: 700; color: #111827; }
    .pm-frac  { font-size: 12px; font-weight: 800; color: #0f172a; }
    .pm-rate  { font-size: 13px; font-weight: 800; min-width: 40px; text-align: right; }
    .pm-bar-track { height: 6px; background: #f3f4f6; border-radius: 3px; overflow: hidden; margin-bottom: 3px; }
    .pm-bar-fill  { height: 100%; border-radius: 3px; }
    .pm-sub { font-size: 12px; font-weight: 700; color: #0f172a; }
    .emi-alert { margin: 0 10px 8px; background: #fee2e2; border: 1px solid #fca5a5; border-radius: 5px; padding: 6px 10px; }
    .emi-alert-title { font-size: 12.5px; font-weight: 800; color: #b91c1c; margin-bottom: 2px; }
    .emi-alert-body  { font-size: 10.5px; font-weight: 700; color: #7f1d1d; }

    .card { border: 1px solid #e5e7eb; border-radius: 6px; padding: 6px 10px; position: relative; overflow: hidden; }
    .card::before { content: ''; position: absolute; top: 0; left: 0; right: 0; height: 3px; }
    .card.vol::before     { background: #1a2b4a; }
    .card.success::before { background: #16a34a; }
    .card.dropped::before { background: #d97706; }
    .card.refunds::before { background: #dc2626; }
    .card-label { font-size: 12.5px; font-weight: 800; color: #334155; letter-spacing: 0.3px; text-transform: uppercase; margin-bottom: 4px; }
    .card-value { font-size: 19px; font-weight: 800; margin-bottom: 2px; line-height: 1.1; }
    .card-sub  { font-size: 10.5px; font-weight: 700; color: #334155; margin-top: 2px; }
    .card-sub2 { font-size: 10px; font-weight: 700; color: #475569; margin-top: 1px; }

    @media print {
      * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
      html, body { width: 1324px; height: 836px; overflow: hidden; }
      #report-root { page-break-inside: avoid; break-inside: avoid; }
    }
  </style>
</head>
<body>
<div id="report-root">
  <div class="report-header">
    <img class="brand-logo" src="${this.vepayLogoDataUri}" alt="VePay" />
    <div class="report-meta">
      <div class="r-title">End-of-Day Settlement Report</div>
      <div class="r-sub">${esc(dateRange)} &nbsp;&middot;&nbsp; Currency: AED &nbsp;&middot;&nbsp; ${esc(String(this.cards.totalTxn))} total requests</div>
    </div>
  </div>

  <div class="top-cards">
    <div class="card vol">
      <div class="card-label">CAPTURED VOLUME</div>
      <div class="card-value" style="color:#1a2b4a">AED ${esc(fmt(this.cards.capturedAmount))}</div>
      <div class="card-sub">of AED ${esc(fmt(this.cards.totalAmount))} attempted</div>
      <div class="card-sub2">${volByValue}% by value &middot; ${esc(String(this.cards.successPercent))}% by txn count</div>
    </div>
    <div class="card success">
      <div class="card-label">SUCCESS RATE</div>
      <div class="card-value" style="color:${rateColor(this.cards.successPercent)}">${esc(String(this.cards.successPercent))}%</div>
      <div class="card-sub">${esc(String(this.cards.capturedTxn))} of ${esc(String(this.cards.totalTxn))} transactions</div>
    </div>
    <div class="card dropped">
      <div class="card-label">CANCELLATIONS</div>
      <div class="card-value" style="color:#d97706">${esc(String(this.cards.droppedTxn))}</div>
      <div class="card-sub">${esc(String(this.cards.droppedPercent))}% of requests</div>
    </div>
    <div class="card refunds">
      <div class="card-label">REFUNDS</div>
      <div class="card-value" style="color:#dc2626">${esc(String(this.cards.refundedTxn))}</div>
      <div class="card-sub">AED ${esc(fmt(this.cards.refundedAmount || 0))} refunded</div>
      <div class="card-sub2">${esc(String(this.cards.refundedPercent))}% of requests</div>
    </div>
  </div>

  <div class="main-section">
    <div class="col-left">
      <div class="panel">
        <div class="panel-hdr">MERCHANT CAPTURE BREAKDOWN &ndash; ATTEMPTED VS CAPTURED</div>
        <div class="tcards">
          ${terminalCards}
          ${gtCard}
        </div>
      </div>
    </div>
    <div class="col-pm">
      <div class="pm-panel">
        <div class="pm-panel-hdr">PAYMENT METHOD &ndash; CAPTURE RATE</div>
        <div class="pm-list">${pmItems}</div>
        ${emiAlertHtml}
      </div>
    </div>
  </div>

  </div>
  <script src="${window.location.origin}/enbd-eod-print.js"></script>
</body>
</html>`;

    const w = window.open('', '_blank', 'width=1500,height=1000');
    if (w) {
      w.document.open(); w.document.write(html); w.document.close();

      // The PDF is generated client-side (print window), so no server request is
      // made for the download itself — fire the audit beacon so the activity log
      // records this export like other report exports. Fire-and-forget: a failure
      // must never surface to the user or break the download.
      this.apiService
        .post(`${this.API_URL}/base/eod-report/export-log`, {
          format: 'pdf',
          from_date: this.currentFilters.from_date || '',
          to_date: this.currentFilters.to_date || ''
        })
        .pipe(catchError(() => of(null)))
        .subscribe();
    } else {
      this.showToastMsg('Popup blocked. Please allow popups for this site.', 'error');
    }
  }

  // ── Helpers ──────────────────────────────────────────────────────────────
  formatAmount(v: number | undefined): string {
    if (!v) return '0';
    return v.toLocaleString('en-AE', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }

  formatCompactAmount(v: number): string {
    if (!v) return '0';
    if (v >= 1_000_000) return (+(v / 1_000_000).toFixed(2)) + 'M';
    if (v >= 1_000)     return (+(v / 1_000).toFixed(1)) + 'K';
    return v.toLocaleString('en-AE', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }

  getSuccessClass(p: number): string {
    // >60% green (high), 50-60% amber (medium), <50% red (low)
    if (p > 60) return 'success-high';
    if (p >= 50) return 'success-medium';
    return 'success-low';
  }

  getPaymentMethodLabel(pt: string): string {
    const map: Record<string, string> = { 'CARD': 'Cash', 'Points + CARD': 'Cash+Points', 'Points': 'Points', 'EMI': 'EMI', 'POINT_TO_POINT': 'Point to Point', 'Unknown': 'Dropped' };
    return map[pt] ?? pt;
  }

  getPaymentMethodColor(pt: string): string {
    const map: Record<string, string> = { 'CARD': '#2563eb', 'Points + CARD': '#059669', 'Points': '#7c3aed', 'EMI': '#d97706', 'POINT_TO_POINT': '#0891b2', 'Dropped': '#9ca3af' };
    return map[pt] ?? '#9ca3af';
  }

  /** Light, distinct background tint per terminal row (soft pastel palette). */
  private readonly terminalBgPalette = ['#bfdbfe', '#fde68a', '#bbf7d0', '#fbcfe8', '#a5f3fc', '#fed7aa', '#ddd6fe', '#d9f99d', '#fecdd3', '#e9d5ff'];
  getTerminalBg(index: number): string {
    return this.terminalBgPalette[index % this.terminalBgPalette.length];
  }

  /** Matching stronger accent colour for each row's bold left border. */
  private readonly terminalBorderPalette = ['#3b82f6', '#f59e0b', '#22c55e', '#ec4899', '#06b6d4', '#f97316', '#8b5cf6', '#84cc16', '#f43f5e', '#a855f7'];
  getTerminalBorder(index: number): string {
    return this.terminalBorderPalette[index % this.terminalBorderPalette.length];
  }

  /** Hex colour for the capture-rate mini bar, mirroring getSuccessClass thresholds. */
  getSuccessColor(percent: number): string {
    // >60% green, 50-60% amber, <50% red
    if (percent > 60) return '#16a34a';
    if (percent >= 50) return '#d97706';
    return '#dc2626';
  }

  /** Share of captured txns for one payment method within a terminal row. */
  getTerminalPmPercent(row: EodRow, type: string): string {
    // Payments Breakdown shows CAPTURED transactions only (txn count + amount).
    const totalPmTxn = (row.cashCapTxn || 0) + (row.cashPtsCapTxn || 0) + (row.pointsCapTxn || 0) + (row.ptpCapTxn || 0) + (row.emiCapTxn || 0);
    if (totalPmTxn === 0) return '0.0';
    let txn = 0;
    switch (type) {
      case 'cash': txn = row.cashCapTxn || 0; break;
      case 'cashPts': txn = row.cashPtsCapTxn || 0; break;
      case 'points': txn = row.pointsCapTxn || 0; break;
      case 'ptp': txn = row.ptpCapTxn || 0; break;
      case 'emi': txn = row.emiCapTxn || 0; break;
    }
    return ((txn / totalPmTxn) * 100).toFixed(1);
  }

  get emiAlert(): EodPaymentMethod | null {
    const emi = this.paymentMethods.find(p => p.payment_type === 'EMI');
    return (emi && emi.totalTxn > 0 && emi.captureRate === 0) ? emi : null;
  }

  private showToastMsg(msg: string, type: 'success' | 'error' | 'warning' | 'info'): void {
    this.toastMessage = msg; this.toastType = type; this.showToast = true;
    setTimeout(() => { this.showToast = false; this.cdr.detectChanges(); }, 4000);
  }
}
