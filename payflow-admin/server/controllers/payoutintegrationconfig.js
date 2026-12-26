// sonarjs:disable

// Common status code sets for payout integrations
const PAYOUT_STATUS_CODES = {
  BASIC_SUCCESS_PENDING_FAILED_REJECTED: [
    { code: "SUCCESS", desc: "Success" },
    { code: "PENDING", desc: "PENDING" },
    { code: "FAILED", desc: "FAILED" },
    { code: "REJECTED", desc: "REJECTED" }
  ],

  COGENTMIND_STANDARD: [
    { code: "SUCCESS", desc: "SUCCESS" },
    { code: "FAIL", desc: "Transaction is Fail" },
    { code: "PENDING", desc: "Transaction is pending" }
  ],

  LOWERCASE_SUCCESS_FAILURE_PENDING: [
    { code: "success", desc: "SUCCESS" },
    { code: "failure", desc: "FAIL" },
    { code: "pending", desc: "PENDING" }
  ],

  DIGIPAY_EXTENDED: [
    { code: "success", desc: "SUCCESS" },
    { code: "failure", desc: "FAILED" },
    { code: "pending", desc: "PENDING" },
    { code: "pending", desc: "HOLD" },
    { code: "pending", desc: "REFUND" }
  ],

  KITZONE_MIXED_CASE: [
    { code: "success", desc: "SUCCESS" },
    { code: "failed", desc: "FAILED" },
    { code: "FAILURE", desc: "FAILED" },
    { code: "SUCCESS", desc: "SUCCESS" },
    { code: "fail", desc: "fail" },
    { code: "Success", desc: "Success" }
  ],

  METAPAY_STANDARD: [
    { code: "Completed", desc: "SUCCESS" },
    { code: "Initiated", desc: "Pending" }
  ],

  UPPERCASE_SUCCESS_FAILURE: [
    { code: "SUCCESS", desc: "SUCCESS" },
    { code: "FAILURE", desc: "FAILURE" }
  ],

  EKO_NUMERIC: [
    { code: "0", desc: "SUCCESS" },
    { code: "69", desc: "FAILURE" }
  ],

  RAZORPAY_STANDARD: [
    { code: "captured", desc: "Success" },
    { code: "created", desc: "Created" },
    { code: "failed", desc: "Failed" },
    { code: "processed", desc: "Processed" }
  ],

  JUSPAY_STANDARD: [
    { code: "CHARGED", desc: "Successful" },
    { code: "AUTHORIZATION_FAILED", desc: "AUTHORIZATION_FAILED" },
    { code: "FAILED", desc: "FAILED" },
    { code: "PENDING", desc: "PENDING" },
    { code: "PENDING_VBV", desc: "PENDING" },
    { code: "NEW", desc: "Newly created order." },
    { code: "JUSPAY_DECLINED", desc: "User input is not accepted by the underlying PG." },
    { code: "AUTHORIZING", desc: "Transaction status is pending from bank." },
    { code: "SUCCESS", desc: "Refund Success" },
    { code: "REFUND_FAILED", desc: "Refund Failed" },
    { code: "REFUND_PENDING", desc: "Refund Pending" }
  ],

  ICICI_STANDARD: [
    { code: "00", desc: "Success" },
    { code: "U29", desc: "Failed" },
    { code: "PENDING", desc: "Pending" },
    { code: "SUCCESS", desc: "Success" },
    { code: "INPROGRESS", desc: "Inprogress" },
    { code: "FAILURE", desc: "Failure" },
    { code: "FAIL", desc: "Fail" }

  ]

};

module.exports = {
  "eazypay.seamless": {
    title: "Eazypay",
    credentials: [
      "MID",
      "SEC",
      "API_URL",
      "STATUS_URL"
    ],
    statusCodes: PAYOUT_STATUS_CODES.BASIC_SUCCESS_PENDING_FAILED_REJECTED
  },

  "cogentmind.seamless": {
    title: "Cogentmind Seamles",
    credentials: [
      "MOBILE_NO",
      "ENVIRONMENT",
      "MERCHANT_ID",
      "SUBMERCHANT_ID",
      "SUBMERCHANT_NAME",
      "PASWORD",
      "PASSPHRASE",
      "QR_URL",
      "STATUS_URL"
    ],
    statusCodes: PAYOUT_STATUS_CODES.COGENTMIND_STANDARD
  },

  "upithreesixtyfive.seamless": {
    title: "UPI 365 Seamles",
    credentials: [
      "USERNAME",
      "PASSWORD",
      "TOKEN",
      "QR_URL",
      "STATUS_URL"
    ],
    statusCodes: PAYOUT_STATUS_CODES.LOWERCASE_SUCCESS_FAILURE_PENDING
  },

  "digipay.seamless": {
    title: "Digipay Seamles",
    credentials: [
      "TOKEN",
      "HASH_KEY",
      "URL"
    ],
    statusCodes: PAYOUT_STATUS_CODES.DIGIPAY_EXTENDED
  },

  "kitzone.seamless": {
    title: "Kitzone Seamles",
    credentials: [
      "USER_ID",
      "PIN",
      "TRANSACTION_URL",
      "SINGLE_SECRET",
      "SINGLE_TOKEN",
      "STATUS_SECRET",
      "STATUS_TOKEN",
      "UPI_SECRET",
      "UPI_TOKEN"
    ],
    statusCodes: PAYOUT_STATUS_CODES.KITZONE_MIXED_CASE
  },

  "metapay.seamless": {
    title: "Metapay Seamles",
    credentials: [
      "API_KEY",
      "SECRET",
      "EWALLET",
      "URL",
      "STATUS_URL"
    ],
    statusCodes: PAYOUT_STATUS_CODES.METAPAY_STANDARD
  },

  "pinwallet.seamless": {
    title: "PinWallet Seamles",
    credentials: [
      "USERNAME",
      "PASSWORD",
      "PAYOUT_URL",
      "PAYOUT_STATUS_URL"
    ],
    statusCodes: PAYOUT_STATUS_CODES.UPPERCASE_SUCCESS_FAILURE
  },

  "eko.seamless": {
    title: "Eko Seamles",
    credentials: [
      "DEVELOPER_KEY",
      "SECRET_KEY",
      "INITIATOR_ID",
      "USER_CODE",
      "URL",
      "STATUS_URL"
    ],
    statusCodes: PAYOUT_STATUS_CODES.EKO_NUMERIC
  },
  "razorpay.nonseamless": {
    "title": "Razor Pay Nonseamless",
    "credentials": [
      "PASSWORD",
      "MID",
      "STATUS_URL",
      "PAYMENT_URL",
      "CAPTURE_URL",
      "ORDER_URL",
      "PAY_METHOD_CONFIG"
    ],
    "statusCodes": PAYOUT_STATUS_CODES.RAZORPAY_STANDARD
  },
  "razorpay.seamless": {
    "title": "Razor Pay Seamless",
    "credentials": [
      "PASSWORD",
      "MID",
      "ORDER_URL",
      "PAYMENT_URL",
      "STATUS_URL",
      "CAPTURE_URL"
    ],
    "statusCodes": PAYOUT_STATUS_CODES.RAZORPAY_STANDARD
  },
  "juspay.nonseamless": {
    "title": "Juspay NonSeamles",
    "credentials": [
      "MERCHANT_ID",
      "CLIENT_ID",
      "API_KEY",
      "ORDER_URL",
      "STATUS_URL",
      "GATEWAY_REFERENCE_CODE",
      "CARD_ENCODING_VERSION",
      "CARD_ENCODING_KEY",
      "WEBHOOK_URL",
      "PAYLINK_EXPIRY"
    ],
    "statusCodes": PAYOUT_STATUS_CODES.JUSPAY_STANDARD
  },
  "juspay.seamless": {
    "title": "Juspay Seamles",
    "credentials": [
      "MERCHANT_ID",
      "API_KEY",
      "ORDER_URL",
      "STATUS_URL",
      "GATEWAY_REFERENCE_CODE",
      "CARD_ENCODING_VERSION",
      "CARD_ENCODING_KEY"
    ],
    "statusCodes": PAYOUT_STATUS_CODES.JUSPAY_STANDARD
  },
  "icici.seamless": {
    "title": "ICICI Seamless",
    "credentials": [
      "URL",
      "API_KEY",
      "DEVICE_ID",
      "PROFILE_ID",
      "PASSCODE",
      "CLIENT_BCID",
      "CRPID",
      "CRPUSR",
      "AGGREGATOR_ID"
    ],
    "statusCodes": PAYOUT_STATUS_CODES.ICICI_STANDARD
  }
};