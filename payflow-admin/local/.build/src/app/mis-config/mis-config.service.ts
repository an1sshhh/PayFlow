import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';
import { MisConfig, ApiResponse, ReferenceData, MerchantOption } from './mis-config.model';

@Injectable({
  providedIn: 'root'
})
export class MisConfigService {
  private apiUrl = `${environment.apiUrl}/mis-config`;
  private readonly http = inject(HttpClient);

  /**
   * Get list of MIS Configs with pagination and filters
   */
  list(
    page = 1,
    pagesize = 10,
    filters?: object,
    sortby = 'createdAt',
    sortdirection = -1
  ): Observable<ApiResponse<MisConfig[]>> {
    const payload = {
      page,
      pagesize,
      filters: filters || {},
      sortby,
      sortdirection
    };
    return this.http.post<ApiResponse<MisConfig[]>>(`${this.apiUrl}/list`, payload);
  }

  /**
   * Get single MIS Config by ID
   */
  getById(id: string): Observable<ApiResponse<MisConfig>> {
    return this.http.get<ApiResponse<MisConfig>>(`${this.apiUrl}/${id}`);
  }

  /**
   * Create new MIS Config
   */
  create(data: MisConfig): Observable<ApiResponse<MisConfig>> {
    return this.http.post<ApiResponse<MisConfig>>(`${this.apiUrl}/create`, data);
  }

  /**
   * Update MIS Config
   */
  update(id: string, data: MisConfig): Observable<ApiResponse<MisConfig>> {
    return this.http.put<ApiResponse<MisConfig>>(`${this.apiUrl}/${id}`, data);
  }

  /**
   * Delete MIS Config (soft delete)
   */
  delete(id: string): Observable<ApiResponse<MisConfig>> {
    return this.http.delete<ApiResponse<MisConfig>>(`${this.apiUrl}/${id}`);
  }

  /**
   * Copy (duplicate) a MIS Config server-side
   */
  copy(id: string): Observable<ApiResponse<MisConfig>> {
    return this.http.post<ApiResponse<MisConfig>>(`${this.apiUrl}/copy/${id}`, {});
  }

  /**
   * Get reference data for form dropdowns
   */
  getReferenceData(): Observable<ApiResponse<ReferenceData>> {
    return this.http.get<ApiResponse<ReferenceData>>(`${this.apiUrl}/reference/all`);
  }

  /**
   * Get active merchants for the Merchant dropdown.
   * Same pattern as reports-server funnel view: POST /base/list with model + fields.
   */
  getMerchants(): Observable<ApiResponse<{ items: MerchantOption[] }>> {
    return this.http.post<ApiResponse<{ items: MerchantOption[] }>>(
      `${environment.apiUrl}/base/list`,
      { model: 'merchant', fields: ['_id', 'name', 'mid'] }
    );
  }
}
