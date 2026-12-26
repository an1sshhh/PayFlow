import { inject, Injectable } from "@angular/core";
import { ApiService } from "./api.service";
import { environment } from "../../../environments/environment";

@Injectable({
  providedIn: "root",
})
export class BackendService {
  private readonly ApiService: ApiService = inject(ApiService);
  private readonly API_URL = environment.apiUrl;

  public loadAcquirer(id: string | undefined) {
    if (id == undefined) {
      return this.ApiService.get("/acquirer/acquirer/byid");
    } else {
      return this.ApiService.get("/acquirer/acquirer/byid/" + id);
    }
  }

  public listData(filtermodel: any) {
    return this.ApiService.post("/base/list", filtermodel);
  }

  public getAcqIntegrationInfo() {
    return this.ApiService.get("/base/acqinfo");
  }

  public create(data: any, model: any) {
    return this.ApiService.post("/base/create", {
      model: model,
      data: data,
    });
  }
  public findById(id: any, fields: any, model: any) {

    return this.ApiService.post("/base/find/data/byid", {
      id: id,
      model: model,
      fields: fields,
    });
  }
  public rejectRequest(id: any) {
    return this.ApiService.post("/merchant/reject/new/request", {
      id: id,
    });
  }
  public approveRequest(id: any) {
    return this.ApiService.post("/merchant/approve/new/request", {
      id: id,
    });
  }
  public getMerchantOnboardingData(id: any) {
    if (id == undefined) {
      return this.ApiService.get("/merchant/merchant_onboard/byid");
    } else {
      return this.ApiService.get(
        "/merchant/merchant_onboard/byid/" + id
      );
    }
  }

  public getDocumentDataByType(cat_type: any) {
    return this.ApiService.post(`/merchant/merchant/documents_by_type`, { cat_type: cat_type }
    );
  }
  public ApproveMerchantRequests(id: any, data: any) {
    return this.ApiService.post('/merchant/merchant/updateApproveRequests', { id: id, data: data });
  }

  public loadWhitelabel(id: string) {
    const requestBody = {
      model: "whitelabel",
      id: id,
      fields: [
        "app_name",
        "url",
        "merchanturl",
        "color",
        "desc",
        "logo",
        "status",
      ]
    };
    return this.ApiService.post(this.API_URL + "/base/find/data/byid", requestBody);
  }

  public createWhitelabel(data: FormData | any) { // NOSONAR
    return this.ApiService.post(this.API_URL + "/coupon_mgmt/create_whitelabel", data);
  }



  public updateWhitelabel(data: FormData | any) { // NOSONAR
    return this.ApiService.post(this.API_URL + "/coupon_mgmt/create_whitelabel", data);
  }

  public loadStatusCodes(id: string) {
    const requestBody = {
      model: "status_codes",
      id: id,
      fields: [
        "code",
        "desc",
        "abbreviation",
        "message",
        "status",
      ]
    };
    return this.ApiService.post(this.API_URL + "/base/find/data/byid", requestBody);
  }

  getApiUrl(): string {
    return this.API_URL; // Return your API base URL
  }

  public getCountries() {

    return this.ApiService.get(
      this.API_URL + `/base/get/countries/data`
    );
  }
  public getStates(iso: any) {

    return this.ApiService.post(
      this.API_URL + `/base/get/states/${iso}`, { country: iso }
    );
  }
  public getCities(state: any) {

    return this.ApiService.post(
      this.API_URL + `/base/get/cities/data`, { state_code: state.state_code, country_code: state.country_code }
    );
  }
  public MerchantRegistration(data: any) {
    return this.ApiService.post(this.API_URL + '/auth/merchant/new/registration', data);
  }

  public getTimezones() {
    return this.ApiService.get(this.API_URL + '/base/timezones');
  }
  public checkResendOTP(email: string, password: string) {
    return this.ApiService.post(this.API_URL + '/base/resendOtpCount', { email, password, model: "resendCount" })
  }

}