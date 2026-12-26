export interface Ga4EventType {
  label: string;   // max 60 characters
  value: string;   // max 40 characters, lowercase alphanumeric + underscores
}

export const GA4_EVENT_TYPES: Ga4EventType[] = [
  { label: 'Page View', value: 'payment_page_view' },
  { label: 'Select Payment Methd', value: 'payment_method_selected' },
  { label: 'Cancel By User', value: 'payment_user_cancel' },
  { label: 'Session Expire', value: 'payment_session_expired' },
  { label: 'Slider Update', value: 'payment_slider_click' },
  { label: 'Payment Checkout', value: 'payment_checkout_click' },
  { label: 'Language Toggle', value: 'payment_language_toggle' },
];
