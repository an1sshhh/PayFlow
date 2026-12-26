
export const environment = {
  mode: 'DEV',
  production: false,
  apiUrl: 'http://localhost:3001/api',
  appName: 'VMS Admin',
  apiTimeout: 30000,
  otpResendTime: 60, // seconds
  sessionTimeout: 3600000, // 1 hour in milliseconds
  supportEmail: 'support@vms-admin.com',
  version: '1.0.0',
  
  IdleTimeout: 15 // minutes; PCI DSS 8.2.8. Server enforces the same via SESSION_IDLE_TIMEOUT_MINUTES
};
