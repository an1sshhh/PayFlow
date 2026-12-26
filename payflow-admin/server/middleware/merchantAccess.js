module.exports.menus = () => [
    {
        id: "dashboards",
        title: 'Dashboards',
        page: '/dashboard',
    },
    {
        id: 'transactions',
        title: 'Transactions',
        submenu: [
            {
                id: 'payin_transactions',
                title: 'Pay-In',
                page: '/transactions',
            },
            {
                id: 'payout_transactions',
                title: 'Pay-Out',
                page: '/payout_transactions',
            },
            {
                id: 'payin_reconciliation',
                title: 'Pay-In(Custom)',
                page: '/payin_reconciliation',
            },
            {
                id: 'payin_combined',
                title: 'Pay-In (All)',
                page: '/payin_combined',
            },
            {
                id: 'payin_dashboard',
                title: 'Pay-In Dashboard',
                page: '/payin_dashboard',
            },
        ]
    },
    {
        id: 'collect',
        title: 'Collect',
        page: '/collect',
    },
    {
        id: 'payout',
        title: 'Payout',
        submenu: [
            {
                id: 'makepayment',
                title: 'Ledger',
                page: '/payout/ledger',
            },
            {
                id: 'contacts',
                title: 'Contacts',
                page: '/payout/contacts',
            },
            {
                id: 'bulk_payout',
                title: 'Bulk Payout',
                page: '/payout/bulk_payout',
            },
        ]
    },
    {
        id: 'settlements',
        title: 'Settlements',
        page: '/settlements',
    },
    {
        id: 'tickets',
        title: 'Tickets',
        page: '/tickets',
    },
    {
        id: 'reports',
        title: 'Reports',
        submenu: [
            {
                id: 'report_transactions',
                title: 'Transactions',
                page: '/reports/transations',
            },
            {
                id: 'payout_transaction_report',
                title: 'Payout Transaction',
                page: '/reports/payout-transaction-report',
            },
            {
                id: 'report_settlements',
                title: 'Settlements',
                page: '/settlements',
            },
            {
                id: 'reports_sftp_scheduler',
                title: 'SFTP Scheduler',
                page: '/reports/sftp-scheduler',
            },
            {
                id: 'reports_eod_report',
                title: 'ENBD EOD',
                page: '/reports/eod-report',
            },
             {
                id: 'reports_recon_txn_report',
                title: 'Recon Transaction Report',
                page: '/reports/recon-txn-report',
            },
            {
                id: 'reports_recon_txn_audit_logs',
                title: 'Recon Transaction Audit Logs',
                page: '/reports/recon-txn-audit-logs',
            },
            {
                id: 'reports_recon_txn_compare',
                title: 'Recon Transaction Compare',
                page: '/reports/recon-txn-compare',
            }
        ]
    },
    {
        id: 'settings',
        title: 'Settings',
        page: '',
        submenu: [
            {
                id: 'developers',
                title: 'Developers',
                page: '/developer',
            },
            {
                id: 'webhook',
                title: 'Webhook',
                page: '/webhook',
            },
            {
                id: 'user_management',
                title: 'User Management',
                page: '/user-management'
            },
            {
                id: 'terminals',
                title: 'Terminals',
                bullet: 'dot',
                icon: 'flaticon2-list-2',
                page: '/terminals'
            },
            {
                id: 'bankaccounts',
                title: 'Bank Accounts',
                bullet: 'dot',
                icon: 'flaticon2-list-2',
                page: '/settlement-bankaccounts'
            },
            {
                id: 'urlwhitelisting',
                title: 'Business Whitelisting',
                bullet: 'dot',
                icon: 'flaticon2-list-2',
                page: '/url-whitelisting'
            },
            {
                id: 'siteconfig',
                title: 'Site Configuration',
                bullet: 'dot',
                icon: 'flaticon2-list-2',
                page: '/site-configurations'
            }
        ]
    },
    {
        id: 'ach',
        title: 'Visa Payments',
        page: '',
        submenu: [
            {
                id: 'visa-dashboard',
                title: 'Dashboard',
                page: '/visa-dashboard',
                icon: 'dashboard'
            },
            {
                id: 'ach-bank-onboarding',
                title: 'ACH and SFTP Configurations',
                page: '/ach-bank-onboarding',
                icon: 'coins'
            },
            {
                id: 'ach-transaction-activity',
                title: 'Transaction Activity',
                page: '/ach-transaction-activity',
                icon: 'coins'
            },
            {
                id: 'fund-settlement-monitoring',
                title: 'Fund Settlement Monitoring',
                page: '/fund-settlement-monitoring',
                icon: 'medal'
            },
            {
                id: 'ach-returns-dashboard',
                title: 'Returns Dashboard',
                page: '/ach-returns-dashboard',
                icon: 'report'
            },
            {
                id: 'ach-returns-exception',
                title: 'Returns Exception',
                page: '/ach-returns-exception',
                icon: 'siren'
            },
            {
                id: 'nacha-statistics-trends',
                title: 'Statistics and Trends',
                page: '/nacha-statistics-and-trends',
                icon: 'report'
            },
            {
                id: 'ach-statistics-trends',
                title: 'Transaction Statistics',
                page: '/ach-statistics-and-trends',
                icon: 'report'
            },
            {
                id: 'ach-reports',
                title: 'Reports',
                page: '/ach-reports',
                icon: 'report'
            }
        ]
    },
    {

        id: 'merchant_management',
        title: 'Merchant Management',
        page: '/merchant',
        submenu: [
            {
                id: 'merchant_routes',
                title: 'Merchant Routes',  // Changed from 'Merchant List' to 'Merchant Routes'
                page: '/merchant-route',
            },
             {
                id: 'email-alert',
                title: 'Email-Alerts',
                page: '/email-alerts',
            },
        ]
    },
     {
        id: 'bank',
        title: 'Bank',
        page: '',
        submenu: [
            {
                id: 'bank_dashboard',
                title: 'Dashboard',
                page: '/bank-dashboard',
            },
             {
                id: 'entry-creation',
                title: 'Payment Request',
                page: '/entry-creation',
                icon: 'tool'
            },
            {
                id: 'user-onboarding',
                title: 'User Onboarding',
                page: '/user-onboarding',
            },
            {
                id: 'bank_reports',
                title: 'Bank Reports',
                page: '/bank-reports',
            }
        ]
    },
    {
        id: 'user',
        title: 'User',
        page: '',
        submenu: [
            {
                id: 'user_dashboard',
                title: 'Dashboard',
                page: '/user-dashboard',
            },
             {
                id: 'request-payment',
                title: 'Request Payment',
                page: '/request-payment',
            },
            {
                id: 'payment-flow',
                title: 'Payment Flow',
                page: '/payment-flow',
            },
            {
                id: 'user_reports',
                title: 'User Reports',
                page: '/user-reports',
            }
        ]
    },

]