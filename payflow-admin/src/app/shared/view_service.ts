// Angular reads the same encryption settings as the API. Only these values belong in the browser.
export const CASE1 = import.meta.env.ENCRYPTION_STATUS === 'true';
export const CASE2 = import.meta.env.AES_SECRET;
export const CASE3 = import.meta.env.RSA_PUBLIC_KEY;

export const CASE4 =
  '1Ju0OqncA+yEJXfcTNuZ4bGha8Qn/tE4R/uZ97riUiM=';

// Old code compatibility keys
export const CASE5 =
  'U2FsdGVkX19eYWOHlQMS2PufIeNBl3klYQSH6c7MVIQ=';

export const CASE6 = 'authf649fc9a5f55';
