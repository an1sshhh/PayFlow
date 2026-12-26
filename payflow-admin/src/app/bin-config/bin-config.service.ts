import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiService } from '../shared/services/api.service';

/**
 * BinConfigService — Uses the same API endpoints as Velocity Monitoring
 * to ensure both pages are always in sync.
 *
 * Data flow:
 *   Read:   GET /merchant/velocity/byid/:id → merchant.monitoring.restrictbinrange
 *   Write:  POST /base/create { model: "merchant", data: { _id, monitoring, updatedata } }
 *   Delete: POST /base/create { model: "merchant", data: { _id, monitoring }, deleteBinData }
 *
 * The backend's dualWriteToBinConfig/dualDeleteFromBinConfig in base.controller.js
 * automatically syncs to merchantBinConfig collection.
 */
@Injectable({
  providedIn: 'root'
})
export class BinConfigService {
  private readonly apiService = inject(ApiService);

  /**
   * List BIN rules from merchant.monitoring.restrictbinrange (same source as velocity).
   * Single efficient API call with server-side pagination.
   */
  listBinRules(params: {
    page: number;
    pagesize: number;
    sortby?: string;
    sortdirection?: number;
    filters?: Record<string, any>;
  }): Observable<any> {
    return this.apiService.post('/bin-config/list-monitoring', params);
  }

  /**
   * Get merchant list for the dropdown.
   */
  getMerchants(): Observable<any> {
    return this.apiService.get('/bin-config/merchants');
  }

  /**
   * Fetch a merchant's monitoring data (includes restrictbinrange array).
   */
  getMerchantMonitoring(merchantId: string): Observable<any> {
    return this.apiService.get('/merchant/velocity/byid/' + merchantId);
  }

  /**
   * Save BIN rule (add or edit) — same as velocity monitoring.
   * Sends full monitoring object + updatedata for dual-write.
   */
  saveBinRule(merchantId: string, monitoring: any, updatedata: any): Observable<any> {
    return this.apiService.post('/base/create', {
      model: 'merchant',
      data: {
        _id: merchantId,
        monitoring: monitoring,
        updatedata: updatedata
      }
    });
  }

  /**
   * Delete BIN rule — same as velocity monitoring.
   * Sends monitoring without the deleted item + deleteBinData for dual-delete.
   */
  deleteBinRule(merchantId: string, monitoring: any, deleteBinData: { digits: string; digitsTo: string }): Observable<any> {
    return this.apiService.post('/base/create', {
      model: 'merchant',
      data: {
        _id: merchantId,
        monitoring: monitoring
      },
      deleteBinData: deleteBinData
    });
  }

  /**
   * Bulk create BIN rules from CSV data.
   * Accepts array of BIN objects and uploads to merchant.
   */
  bulkCreateBinRules(merchantId: string, bins: any[]): Observable<any> {
    return this.apiService.post('/bin-config/bulk-create', {
      merchant_id: merchantId,
      bins: bins
    });
  }
}
