import { MerchantAccess, MerchantPermission, SelectOption } from '../shared/models';

export const MERCHANT_PANEL_ROLE_OPTIONS: readonly SelectOption<MerchantAccess['role']>[] = [
  { value: 'ADMIN', label: 'Merchant Admin' },
  { value: 'USER', label: 'Merchant User' },
];

export interface AccessPermissionRow {
  id: MerchantPermission | 'dashboard';
  permission: string;
  description: string;
}

export const ACCESS_ROWS: AccessPermissionRow[] = [
  {
    id: 'dashboard',
    permission: 'Dashboard',
    description: 'View merchant summaries. Included for everyone.',
  },
  {
    id: 'transactions',
    permission: 'Transactions',
    description: 'View, create, capture, cancel and sync payments.',
  },
  {
    id: 'refunds',
    permission: 'Refunds',
    description: 'View the refunds of a transaction. Issuing a refund also requires Transactions.',
  },
  {
    id: 'ledger',
    permission: 'Ledger entries',
    description: 'View the ledger entries of a transaction. Requires Transactions.',
  },
  {
    id: 'webhooks',
    permission: 'Webhooks',
    description: 'Manage endpoints, rotate secrets and replay deliveries.',
  },
  {
    id: 'settings',
    permission: 'Merchant settings',
    description: 'View the merchant profile and payment configuration.',
  },
];

export const ACCESS_KEYS = ACCESS_ROWS.flatMap(({ id }) => (id === 'dashboard' ? [] : [id]));
