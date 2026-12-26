export const environment = {
  // Only these email domains can sign in (server enforces ALLOWED_LOGIN_DOMAINS too).
  allowedLoginDomains: ['vernost.com', 'vernost.in'],
  production: true,
  apiUrl: '/api',
  appName: 'VMS Admin',
  apiTimeout: 30000,
  otpResendTime: 60, // seconds
  sessionTimeout: 3600000, // 1 hour in milliseconds
  supportEmail: 'support@vms-admin.com',
  version: '1.0.0',
  IdleTimeout: 15, // minutes; PCI DSS 8.2.8. Server enforces the same via SESSION_IDLE_TIMEOUT_MINUTES
   encryptionEnabled: true,
  encryptionKey: "f1a34ec0cd9dc6278273675bbe9a769071d9a2c2488f27a5ae66b62ac146681b",
  rsa_public_key: `-----BEGIN PUBLIC KEY-----
  MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEApyQd0GxrjdRN3TR+piUc
  9E7GLXJNC8Ein86NWdpkm0/P8MUc9qGVnegw87kwU6RF8eQtreIMSF8RLOl1NdsM
  Y5RGMqwXwBKHT8AV8zVjYumQiQg0CgWo/HTyOjDZMtJBVcwKV3gHdaIiKt9tKJu1
  teC/aBiuvAElTdaegmiWycU4tWzltSprGf0HtKGTCbnPazZCmaTXvdDGjVwUuqXy
  lrQy+RexK7QsbaZ+/y7MwC8B2vwto9aS7SfdX+lGbb140HnHL6UrvDJphiWZWgCS
  VGU2SDUyOBk7Cs8Uof5Lu9dzvzC2bvLlYwUR8GCtZ9Motf6/rxqI2EFENRM9bb4m
  GQIDAQAB
  -----END PUBLIC KEY-----`,
  aes_key: "1Ju0OqncA+yEJXfcTNuZ4bGha8Qn/tE4R/uZ97riUiM="
};


//  {
//   mode:'DEV',
//   production: false,
//   apiUrl: 'http://localhost:3001/api',
//   appName: 'VMS Admin',
//   tokenKey: 'vms-admin-token',
//   refreshTokenKey: 'vms-admin-refresh-token',
//   apiTimeout: 30000,
//   otpResendTime: 60, // seconds
//   sessionTimeout: 3600000, // 1 hour in milliseconds
//   supportEmail: 'support@vms-admin.com',
//   version: '1.0.0',
//   encryptionEnabled: true,
//   encryptionKey: "f1a34ec0cd9dc6278273675bbe9a769071d9a2c2488f27a5ae66b62ac146681b",
//   rsa_public_key: `-----BEGIN PUBLIC KEY-----
//   MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEApyQd0GxrjdRN3TR+piUc
//   9E7GLXJNC8Ein86NWdpkm0/P8MUc9qGVnegw87kwU6RF8eQtreIMSF8RLOl1NdsM
//   Y5RGMqwXwBKHT8AV8zVjYumQiQg0CgWo/HTyOjDZMtJBVcwKV3gHdaIiKt9tKJu1
//   teC/aBiuvAElTdaegmiWycU4tWzltSprGf0HtKGTCbnPazZCmaTXvdDGjVwUuqXy
//   lrQy+RexK7QsbaZ+/y7MwC8B2vwto9aS7SfdX+lGbb140HnHL6UrvDJphiWZWgCS
//   VGU2SDUyOBk7Cs8Uof5Lu9dzvzC2bvLlYwUR8GCtZ9Motf6/rxqI2EFENRM9bb4m
//   GQIDAQAB
//   -----END PUBLIC KEY-----`,
//   aes_key: "1Ju0OqncA+yEJXfcTNuZ4bGha8Qn/tE4R/uZ97riUiM="
// };
