import { Injectable } from '@angular/core';

interface CustomerService {
  selected: boolean;
  [key: string]: unknown;
}

interface CustomerData {
  services?: Record<string, CustomerService>;
  [key: string]: unknown;
}

@Injectable({
  providedIn: 'root'
})
export class CustomErrorService {

  /**
   * Validates customer data ensuring all required fields are filled and at least one service is selected
   * @param customer - The customer object to validate
   * @returns boolean - true if validation passes, false otherwise
   */
  validateCustomer(customer: CustomerData): boolean {
    if (!customer || typeof customer !== 'object') {
      return false;
    }

    // Check if all non-service fields are filled
    const hasAllRequiredFields = Object.keys(customer)
      .filter(key => key !== 'services')
      .every(key => {
        const value = customer[key];
        return value !== null && value !== undefined && value.toString().trim() !== ''; // NOSONAR
      });

    // Check if at least one service is selected
    const hasSelectedService = Boolean(customer.services && 
      Object.values(customer.services).some((service: CustomerService) => service?.selected === true));

    return hasAllRequiredFields && hasSelectedService;
  }
}
