export const environment = {
  production: false,
  appName: 'PayFlow',
  apiUrl: 'http://localhost:4000/core',
  apiTimeout: 30000,
  pollIntervalMs: 8000,
  /** Shown on the login page and in the profile menu. Keep equal to package.json "version". */
  appVersion: '1.0.0',
  /** Minutes without input before IdleTimeoutService signs the user out. */
  idleTimeoutMinutes: 15,
};
