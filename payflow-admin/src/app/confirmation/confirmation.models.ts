/** `GET merchant/callback/confirmation/:id`: the payment a customer is returned to after checkout. */
export interface ConfirmationOrder {
  status: string;
  /** Integer minor units. */
  amount: number;
  currency?: string | null;
  customer_first_name?: string | null;
  customer_last_name?: string | null;
  customer_mobile?: string | null;
  customer_email?: string | null;
  trans_id?: string | null;
  merchant_order_token?: string | null;
  acquirer_name?: string | null;
}

export type ConfirmationTone = 'success' | 'failed' | 'pending';

/** Heading, icon and tone of the result. */
export interface ConfirmationOutcome {
  tone: ConfirmationTone;
  title: string;
}
