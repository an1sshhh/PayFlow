import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';

import { environment } from '../../../environments/environment';
import { GatewayOptionsService } from './gateway-options.service';

describe('GatewayOptionsService', () => {
  let service: GatewayOptionsService;
  let http: HttpTestingController;
  const url = `${environment.apiUrl}/gateways/options`;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withInterceptorsFromDi()), provideHttpClientTesting()],
    });
    service = TestBed.inject(GatewayOptionsService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('maps the options to picker entries in API order and marks disabled acquirers', async () => {
    const result = firstValueFrom(service.loadSelectOptions());
    http.expectOne(url).flush({
      status: true,
      message: 'ok',
      error: null,
      data: [
        { code: 'razorpay', name: 'Razorpay', enabled: true },
        { code: 'second_acquirer', name: '', enabled: false },
      ],
    });
    expect(await result).toEqual([
      { value: 'razorpay', label: 'Razorpay' },
      { value: 'second_acquirer', label: 'Second acquirer (suspended)' },
    ]);
  });

  it('leaves the picker empty when the list cannot be loaded', async () => {
    const result = firstValueFrom(service.loadSelectOptions(null));
    http.expectOne(url).flush(null, { status: 500, statusText: 'Server Error' });
    expect(await result).toEqual([]);
  });
});
