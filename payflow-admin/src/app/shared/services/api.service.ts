import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders, HttpParams, HttpErrorResponse, HttpResponse } from '@angular/common/http';
import { Observable, throwError, BehaviorSubject } from 'rxjs';
import { catchError, timeout, finalize } from 'rxjs/operators';
import { environment } from '../../../environments/environment';
import { ApiResponse } from '../models/common.model';

export interface HttpOptions {
  headers?: HttpHeaders | { [header: string]: string | string[] };
  params?: HttpParams | { [param: string]: string | string[] };
  withCredentials?: boolean;
}

@Injectable({
  providedIn: 'root'
})
export class ApiService {
  private readonly baseUrl = environment.apiUrl;
  private readonly defaultTimeout = environment.apiTimeout;
  
  private readonly loadingSubject = new BehaviorSubject<boolean>(false);
  public loading$ = this.loadingSubject.asObservable();

  constructor(private readonly http: HttpClient) {}

  private setLoading(loading: boolean): void {
    this.loadingSubject.next(loading);
  }

  private getUrl(endpoint: string): string {

    if (endpoint.startsWith('http')) return endpoint;

    // Remove leading '/api' from endpoint if baseUrl already ends with '/api'
    const baseUrl = this.baseUrl.replace(/\/$/, '');
    let cleanEndpoint = endpoint.replace(/^\//, '');

    if (baseUrl.endsWith('/api') && cleanEndpoint.startsWith('api/')) {
      cleanEndpoint = cleanEndpoint.replace(/^api\//, '');
    }

    return `${baseUrl}/${cleanEndpoint}`;
  }


  /**
   * Turn any failed call into an Error with a message a user can act on.
   * The server's own JSON message wins; otherwise network failures, timeouts,
   * rate limits and gateway errors get plain wording instead of raw
   * "Http failure response ... 0 Unknown Error" text.
   */
  private handleError(error: HttpErrorResponse | any): Observable<never> {
    const errorMessage = ApiService.friendlyErrorMessage(error);
    console.error('API Error:', errorMessage, error);
    return throwError(() => new Error(errorMessage));
  }

  static friendlyErrorMessage(error: HttpErrorResponse | any): string {
    // rxjs timeout() fires a TimeoutError, not an HttpErrorResponse.
    if (error?.name === 'TimeoutError') {
      return 'The server is taking too long to respond. Please try again.';
    }

    const status = Number(error?.status ?? -1);
    const body = error?.error;
    // ProgressEvent / ErrorEvent don't exist during server-side rendering.
    const isNetworkEvent = (typeof ProgressEvent !== 'undefined' && body instanceof ProgressEvent)
      || (typeof ErrorEvent !== 'undefined' && body instanceof ErrorEvent);
    const serverMessage = body && typeof body === 'object' && !isNetworkEvent
      ? (body.message || body.msg || body.error?.details)
      : undefined;

    if (status === 429) {
      return serverMessage || 'Too many attempts. Please wait a few minutes and try again.';
    }
    if (serverMessage && typeof serverMessage === 'string') {
      return serverMessage;
    }
    if (status === 0 || isNetworkEvent) {
      return 'Unable to reach the server. Please check your connection and try again.';
    }
    if (status === 502 || status === 503 || status === 504) {
      return 'The service is temporarily unavailable. Please try again in a minute.';
    }
    if (status >= 500) {
      return 'Something went wrong on our side. Please try again.';
    }
    if (status === 404) {
      return 'The requested service was not found.';
    }
    return error?.message || 'An unknown error occurred';
  }

  get<T>(endpoint: string, options?: HttpOptions): Observable<ApiResponse<T>> {
    this.setLoading(true);
    // Enable credentials (cookies) by default
    const optionsWithCredentials = { ...options, withCredentials: true };
    return this.http.get<ApiResponse<T>>(this.getUrl(endpoint), optionsWithCredentials)
      .pipe(
        timeout(this.defaultTimeout),
        catchError(this.handleError),
        finalize(() => this.setLoading(false))
      );
  }

  /** `timeoutMs` overrides the default for heavy calls (e.g. the dashboard summary aggregation). */
  post<T>(endpoint: string, data: any, options?: HttpOptions, timeoutMs: number = this.defaultTimeout): Observable<ApiResponse<T>> {
    this.setLoading(true);
    // Enable credentials (cookies) by default
    const optionsWithCredentials = { ...options, withCredentials: true };
    return this.http.post<ApiResponse<T>>(this.getUrl(endpoint), data, optionsWithCredentials)
      .pipe(
        timeout(timeoutMs),
        catchError(this.handleError),
        finalize(() => this.setLoading(false))
      );
  }

  put<T>(endpoint: string, data: any, options?: HttpOptions): Observable<ApiResponse<T>> {
    this.setLoading(true);
    // Enable credentials (cookies) by default
    const optionsWithCredentials = { ...options, withCredentials: true };
    return this.http.put<ApiResponse<T>>(this.getUrl(endpoint), data, optionsWithCredentials)
      .pipe(
        timeout(this.defaultTimeout),
        catchError(this.handleError),
        finalize(() => this.setLoading(false))
      );
  }

  patch<T>(endpoint: string, data: any, options?: HttpOptions): Observable<ApiResponse<T>> {
    this.setLoading(true);
    // Enable credentials (cookies) by default
    const optionsWithCredentials = { ...options, withCredentials: true };
    return this.http.patch<ApiResponse<T>>(this.getUrl(endpoint), data, optionsWithCredentials)
      .pipe(
        timeout(this.defaultTimeout),
        catchError(this.handleError),
        finalize(() => this.setLoading(false))
      );
  }

  delete<T>(endpoint: string, options?: HttpOptions): Observable<ApiResponse<T>> {
    this.setLoading(true);
    // Enable credentials (cookies) by default
    const optionsWithCredentials = { ...options, withCredentials: true };
    return this.http.delete<ApiResponse<T>>(this.getUrl(endpoint), optionsWithCredentials)
      .pipe(
        timeout(this.defaultTimeout),
        catchError(this.handleError),
        finalize(() => this.setLoading(false))
      );
  }

  // File upload method
  uploadFile<T>(endpoint: string, file: File, additionalData?: any): Observable<ApiResponse<T>> {
    this.setLoading(true);
    const formData = new FormData();
    formData.append('file', file);

    if (additionalData) {
      Object.keys(additionalData).forEach(key => {
        formData.append(key, additionalData[key]);
      });
    }

    return this.http.post<ApiResponse<T>>(this.getUrl(endpoint), formData)
      .pipe(
        timeout(this.defaultTimeout * 3), // Longer timeout for file uploads
        catchError(this.handleError),
        finalize(() => this.setLoading(false))
      );
  }

  // Download file method
  downloadFile(endpoint: string, filename?: string): Observable<Blob> {
    return this.http.get(this.getUrl(endpoint), { responseType: 'blob' })
      .pipe(
        timeout(this.defaultTimeout * 2),
        catchError(this.handleError)
      );
  }

  /**
   * GET a file as a blob with its response headers. Errors are passed through untouched (the body is a Blob),
   * so the caller can read the server's message. `timeoutMs` suits slow server-built files such as large PDFs.
   */
  getBlob(endpoint: string, timeoutMs: number = this.defaultTimeout * 2): Observable<HttpResponse<Blob>> {
    return this.http.get(this.getUrl(endpoint), { responseType: 'blob', observe: 'response', withCredentials: true })
      .pipe(timeout(timeoutMs));
  }

  // Fixed create method - use this.baseUrl instead of this.API_URL
  public create(data: any, model: string): Observable<any> {
    return this.http.post(this.baseUrl + "/base/create", {
      model: model,
      data: data,
    }).pipe(
      timeout(this.defaultTimeout),
      catchError(this.handleError)
    );
  }

  // Add this method for FormData uploads
  postFormData<T>(endpoint: string, formData: FormData, options?: HttpOptions): Observable<ApiResponse<T>> {
    this.setLoading(true);

    // Don't set Content-Type header for FormData - browser sets it automatically with boundary
    const formDataOptions = {
      ...options,
      headers: {
        ...options?.headers
        // Explicitly don't set Content-Type
      }
    };

    return this.http.post<ApiResponse<T>>(this.getUrl(endpoint), formData, formDataOptions)
      .pipe(
        timeout(this.defaultTimeout * 2), // Longer timeout for file uploads
        catchError(this.handleError),
        finalize(() => this.setLoading(false))
      );
  }
}
