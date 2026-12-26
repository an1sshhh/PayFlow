// sonarjs:disable

// Common status code sets
const STATUS_CODES = {
  BASIC_SUCCESS_PENDING_FAILED: [
    { code: "SUCCESS", desc: "Success" },
    { code: "PENDING", desc: "PENDING" },
    { code: "FAILED", desc: "FAILED" },
    { code: "REJECTED", desc: "REJECTED" }
  ],

  RAZORPAY_STANDARD: [
    { code: "captured", desc: "Success" },
    { code: "created", desc: "Created" },
    { code: "failed", desc: "Failed" },
    { code: "processed", desc: "Processed" }
  ],

  PAYTM_STANDARD: [
    { code: "TXN_SUCCESS", desc: "TXN_SUCCESS" },
    { code: "TXN_FAILURE", desc: "TXN_FAILURE" },
    { code: "TXN_FAILED", desc: "TXN_FAILED" }
  ],

  GETEPAY_STANDARD: [
    { code: "Successful", desc: "Successful" },
    { code: "PENDING", desc: "PENDING" },
    { code: "Failed", desc: "Failed" },
    { code: "FAILED", desc: "FAILED" }
  ],

  PAYG_EXTENSIVE: [
    { code: "0001", desc: "request returning null value" },
    { code: "0002", desc: "Header is null" },
    { code: "0003", desc: "Parameter is null" },
    { code: "0004", desc: "Parameter length" },
    { code: "0005", desc: "UniqueRequestId Length Should not be greater 10 character" },
    { code: "0006", desc: "Url format is not correct" },
    { code: "0007", desc: "Amount should be greater than 0" },
    { code: "0008", desc: "MerchantKeyId is not valid" },
    { code: "0009", desc: "UniqueRequestId is already exist" },
    { code: "0011", desc: "You are not Enabled for DebitCard" },
    { code: "0012", desc: "You are not Enabled for CredtCard" },
    { code: "0013", desc: "You are not Enabled for Upi" },
    { code: "0014", desc: "You are not Enabled for Wallet" },
    { code: "0015", desc: "You are not Enabled for NetBanking" },
    { code: "0016", desc: "You are passing wrong Payment Type" },
    { code: "0017", desc: "IP address is required for Transaction" },
    { code: "0018", desc: "Redirect URL is required for Transaction" },
    { code: "0019", desc: "Payment Type is required for Transaction" },
    { code: "0020", desc: "VPA is required for Transaction" },
    { code: "0021", desc: "Card details are required for Transaction" },
    { code: "0022", desc: "Encryption details are required for Transaction" },
    { code: "0023", desc: "Provided EncryptionKey is not correct" },
    { code: "0024", desc: "Wallet Type is required for transaction" },
    { code: "0025", desc: "Bank Name is required for transaction" },
    { code: "0026", desc: "Invalid Card Number" },
    { code: "0027", desc: "Provided IP address is not valid" },
    { code: "0028", desc: "Provided VPA address is not valid" },
    { code: "0029", desc: "Minimum amount 51 is required for Net Banking" },
    { code: "0030", desc: "Provided Wallet Type is incorrect" },
    { code: "0031", desc: "Card Number Required for Transaction" },
    { code: "0032", desc: "Card Name Required for Transaction" },
    { code: "0033", desc: "Expiry Date Required for Transaction" },
    { code: "0034", desc: "CVV Required for Transaction" },
    { code: "0035", desc: "EncryptionKey Required for Transaction" },
    { code: "0036", desc: "EncryptionType Required for Transaction" },
    { code: "0037", desc: "SaltKey Required for Transaction" },
    { code: "0038", desc: "DeviceType Required for Transaction" },
    { code: "0039", desc: "Please provide correct CVV" },
    { code: "0040", desc: "Please provide correct Expiry Date" },
    { code: "0041", desc: "Already Refund Initiated for this Transaction" },
    { code: "0042", desc: "Provided details are wrong" },
    { code: "0043", desc: "Low Balance" },
    { code: "0044", desc: "Refund is not allowed after 90 days" },
    { code: "0045", desc: "Partial refund is not allowed" },
    { code: "0046", desc: "This country code phone number not allowed" },
    { code: "0047", desc: "Product Data is not passed in proper json format" },
    { code: "0048", desc: "KycData Data is not passed in proper json format" },
    { code: "0049", desc: "Sorry your merchant is not authorized to accept payments. Please contact the admin" },
    { code: "0050", desc: "System Ip Addresss is required" },
    { code: "0051", desc: "Upi MerchantInfo details are not available. Please contact the admin" },
    { code: "0052", desc: "Your order creation stopped as your order value is higher than the risk configuration large limit amount" },
    { code: "0053", desc: "Need to Pass ProductData" },
    { code: "0054", desc: "Transaction is not allowed above 50k ,Please contact admin" }
  ],

  LETZPAY_STANDARD: [
    { code: "000", desc: "Success" },
    { code: "001", desc: "Acquirer Error" },
    { code: "002", desc: "Denied" },
    { code: "003", desc: "Timeout" },
    { code: "004", desc: "Declined" },
    { code: "005", desc: "Authentication not available" },
    { code: "006", desc: "Transaction processing" },
    { code: "007", desc: "Rejected by acquirer" },
    { code: "008", desc: "Duplicate" },
    { code: "009", desc: "Response signature did not match" },
    { code: "010", desc: "Cancelled by user" },
    { code: "011", desc: "Authorization success but error processing recurring payment" },
    { code: "012", desc: "Denied due to fraud detection" },
    { code: "013", desc: "Total refund amount greater than sale amount" },
    { code: "014", desc: "Refund Amount should be less than today's Captured Amount" },
    { code: "015", desc: "Transaction not found" },
    { code: "016", desc: "In case of Full Refund, Refund Amount shall be equal to the Sale Amount" },
    { code: "017", desc: "In case if token is not generated from GPay server" },
    { code: "018", desc: "Duplicate order Id" },
    { code: "019", desc: "Duplicate refund order Id" },
    { code: "020", desc: "Declined due to insufficient balance" },
    { code: "021", desc: "Invalid at acquirer" },
    { code: "022", desc: "Failed at acquirer" },
    { code: "023", desc: "The cardholder is enrolled in Payer Authentication" },
    { code: "024", desc: "Card is not enrolled" },
    { code: "025", desc: "Unable to fetch surcharge details" },
    { code: "026", desc: "Pending" },
    { code: "027", desc: "Duplicate submission on same order ID" },
    { code: "028", desc: "No payment options configured for the merchant" },
    { code: "029", desc: "Transaction rejected by payment gateway" },
    { code: "030", desc: "Authentication Failed" },
    { code: "032", desc: "Pending" },
    { code: "033", desc: "No Transaction Available" },
    { code: "034", desc: "Sum of Product prices and Total Amount Should be Equal" }
  ],

  SABPAISA_STANDARD: [
    { code: "0000", desc: "Success" },
    { code: "0001", desc: "Pending" },
    { code: "0300", desc: "Failure" },
    { code: "0100", desc: "Cancelled" },
    { code: "0999", desc: "Unknown response" },
    { code: "0400", desc: "CHALLAN_GENERATED" },
    { code: "404", desc: "TRANSACTION NOT FOUND" }
  ],

  PAYU_STANDARD: [
    { code: "captured", desc: "Success" },
    { code: "usercancelled", desc: "cancelled" },
    { code: "bounced", desc: "bounced" },
    { code: "dropped", desc: "dropped" },
    { code: "failed", desc: "Failed" },
    { code: "in progress", desc: "in progress" },
    { code: "pending", desc: "Pending" },
    { code: "auth", desc: "Auth" },
    { code: "initiated", desc: "Initiated" }
  ],

  QIKPAY_APEXPAY_STANDARD: [
    { code: "000", desc: "Success" },
    { code: "004", desc: "DECLINED" },
    { code: "001", desc: "ACQUIRER_ERROR" },
    { code: "002", desc: "DENIED" },
    { code: "003", desc: "TIMEOUT" },
    { code: "005", desc: "AUTHENTICATION_UNAVAILABLE" },
    { code: "006", desc: "PROCESSING" },
    { code: "007", desc: "REJECTED" },
    { code: "008", desc: "DUPLICATE" },
    { code: "009", desc: "SIGNATURE_MISMATCH" },
    { code: "010", desc: "CANCELLED" },
    { code: "011", desc: "DENIED_BY_RISK" },
    { code: "012", desc: "INVALID_REQUEST" },
    { code: "013", desc: "REFUND_INSUFFICIENT_BALANCE" },
    { code: "400", desc: "TXN_FAILED" },
    { code: "501", desc: "SENT_TO_BANK" },
    { code: "015", desc: "VALIDATION_FAILED" },
    { code: "300", desc: "PAYMENT_OPTION_NOT_SUPPORTED" },
    { code: "017", desc: "Acquirer service down" },
    { code: "018", desc: "Duplicate order ID" },
    { code: "019", desc: "Duplicate refund order ID" },
    { code: "022", desc: "Failed at acquirer" },
    { code: "026", desc: "Pending" },
    { code: "100", desc: "User not found" },
    { code: "105", desc: "User not approved" },
    { code: "113", desc: "Payment option not supported" },
    { code: "130", desc: "Currency not supported" },
    { code: "207", desc: "Invalid refund amount" }
  ],

  PAISAGATE_EXTENSIVE: [
    { code: "0", desc: "SUCCESS" },
    { code: "1000", desc: "FAILED" },
    { code: "1001", desc: "INVALID-API-KEY" },
    { code: "1002", desc: "INVALID-LIVE-MODE-ACCESS" },
    { code: "1003", desc: "INVALID-ORDER-ID-FIELD" },
    { code: "1004", desc: "ORDER-ID-FIELD-NOT-FOUND" },
    { code: "1005", desc: "INVALID-AUTHENTICATION" },
    { code: "1006", desc: "WAITING-BANK-RESPONSE" },
    { code: "1007", desc: "INVALID-INPUT-REQUEST" },
    { code: "1008", desc: "TRANSACTION-TAMPERED" },
    { code: "1009", desc: "DECLINED-BY-BANK" },
    { code: "1010", desc: "INVALID-AMOUNT" },
    { code: "1011", desc: "AUTHORIZATION-REFUSED" },
    { code: "1012", desc: "INVALID-CARD" },
    { code: "1013", desc: "INVALID-EXPIRY-DATE" },
    { code: "1014", desc: "DENIED-BY-RISK" },
    { code: "1015", desc: "INSUFFICIENT-FUND" },
    { code: "1016", desc: "INVALID-AMOUNT-LIMIT" },
    { code: "1017", desc: "INVALID-TRANSACTION-LIMIT" },
    { code: "1018", desc: "INVALID-DEBIT-AMOUNT-LIMITS" },
    { code: "1019", desc: "INVALID-CREDIT-AMOUNT-LIMIT" },
    { code: "1020", desc: "MAXIMUM-DEBIT-AMOUNT-CROSS" },
    { code: "1021", desc: "MAXIMUM-CREDIT-AMOUNT-CROSS" },
    { code: "1022", desc: "MAXIMUM-TRANSACTION-CROSS" },
    { code: "1023", desc: "HASH-MISMATCH" },
    { code: "1024", desc: "INVALID-PARAMS" },
    { code: "9999", desc: "UNKNOWN-ERROR" },
    { code: "1025", desc: "INVALID-BANK-CODE" },
    { code: "1026", desc: "INVALID-MERCHANT" },
    { code: "1027", desc: "INVALID-TRANSACTION" },
    { code: "1028", desc: "TRANSACTION-NOT-FOUND" },
    { code: "1029", desc: "TRANSACTION-TERMINATED" },
    { code: "1030", desc: "TRANSACTION-INCOMPLETE" },
    { code: "1031", desc: "AUTO-REFUNDED" },
    { code: "1032", desc: "REFUNDED" },
    { code: "1033", desc: "SINGLE-TRANSACTION-LOWER-LIMIT-CROSS" },
    { code: "1034", desc: "SINGLE-TRANSACTION-UPPER-LIMIT-CROSS" },
    { code: "1035", desc: "TRANSACTION-DAILY-LIMIT-CROSS" },
    { code: "1036", desc: "TRANSACTION-MONTHLY-LIMIT-CROSS" },
    { code: "1037", desc: "DAILY-TRANSACTION-NUMBER-CROSS" },
    { code: "1038", desc: "MONTHLY-TRANSACTION-NUMBER-CROSS" },
    { code: "1039", desc: "INVALID-REFUND-AMOUNT" },
    { code: "1040", desc: "INVALID-CVV" },
    { code: "1041", desc: "AUTO-REFUNDED-TNP" },
    { code: "1042", desc: "FAILED-NO-RESPONSE" },
    { code: "1043", desc: "TRANSACTION-CANCELLED" },
    { code: "1044", desc: "UNAUTHORIZED" },
    { code: "1045", desc: "FORBIDDEN" },
    { code: "1046", desc: "TRANSACTION-ALREADY-CAPTURED" },
    { code: "1047", desc: "AUTHORIZED" },
    { code: "1048", desc: "CAPTURED" },
    { code: "1049", desc: "VOIDED" },
    { code: "1050", desc: "NO-RECORD-FOUND" },
    { code: "1051", desc: "ACQUIRER-ERROR" },
    { code: "1052", desc: "INVALID-EMAIL" },
    { code: "1053", desc: "INVALID-PHONE" },
    { code: "1054", desc: "SESSION-TIMEOUT" },
    { code: "1055", desc: "SEAMLESS-NOT-ALLOWED" },
    { code: "1056", desc: "INVALID-VPA" },
    { code: "1057", desc: "3DS-FAILED" },
    { code: "1058", desc: "ACCOUNT-BLOCKED" },
    { code: "1059", desc: "ACQUIRER-MAX-TRANSACTION-LIMIT" },
    { code: "1060", desc: "ACQUIRER-MIN-TRANSACTION-LIMIT" },
    { code: "1061", desc: "ACQUIRER-VELOCITY-LIMIT" },
    { code: "1062", desc: "CARD-EXPIRED" },
    { code: "1063", desc: "HOTLISTED" },
    { code: "1064", desc: "INACTIVE-CARD" },
    { code: "1065", desc: "INCORRECT-PIN" },
    { code: "1066", desc: "INSUFFICIENT-BALANCE" },
    { code: "1068", desc: "INVALID-BIN" },
    { code: "1069", desc: "INVALID-CARDHOLDER-NAME" },
    { code: "1070", desc: "INVALID-CARD-INFO" },
    { code: "1071", desc: "INVALID-INPUT-DATA" },
    { code: "1072", desc: "ISSUER-DECLINE" },
    { code: "1073", desc: "ISSUER-DISALLOWED" },
    { code: "1074", desc: "ISSUER-ERROR" },
    { code: "1075", desc: "ISSUER-LIMIT-DECLINE" },
    { code: "1076", desc: "MAX-RETRIES" },
    { code: "1077", desc: "OTP-LIMIT-EXCEEDED" },
    { code: "1078", desc: "PIN-ATTEMPTS-EXCEEDED" },
    { code: "1079", desc: "RESTRICTED-CARD" },
    { code: "1080", desc: "SUSPECTED-FRAUD" },
    { code: "1081", desc: "TIMEOUT" },
    { code: "1082", desc: "UPI-PIN-NOT-SET" },
    { code: "1083", desc: "UPI-REQUEST-EXPIRED" },
    { code: "1084", desc: "USER-BACK-REFRESH" },
    { code: "1085", desc: "ACQUIRER-DOWN" },
    { code: "1086", desc: "TOO-MANY-RECORDS" },
    { code: "1087", desc: "NOT-ENOUGH-PARAMETERS" },
    { code: "1088", desc: "TRANSACTION-IN-PROCESS" }
  ],

  AIRPAY_STANDARD: [
    { code: "200", desc: "Success" },
    { code: "211", desc: "Transaction in Process" },
    { code: "400", desc: "Failed" },
    { code: "401", desc: "Dropped" },
    { code: "402", desc: "Cancel" },
    { code: "403", desc: "Incomplete" },
    { code: "405", desc: "Bounced" },
    { code: "503", desc: "No Records" }
  ],

  MASTERCARD_STANDARD: [
    { code: "SUCCESS", desc: "SUCCESS" },
    { code: "PENDING", desc: "PENDING" },
    { code: "FAILURE", desc: "FAILURE" },
    { code: "UNKNOWN", desc: "UNKNOWN" }
  ],

  P2PTXN_STANDARD: [
    { code: "000", desc: "Captured" },
    { code: "003", desc: "Timeout" },
    { code: "004", desc: "Declined" },
    { code: "005", desc: "Pending" },
    { code: "007", desc: "Rejected" },
    { code: "008", desc: "Duplicate" },
    { code: "010", desc: "Cancelled" },
    { code: "012", desc: "Denied due to fraud" },
    { code: "022", desc: "Failed at Acquirer" },
    { code: "026", desc: "Denied by risk" },
    { code: "027", desc: "Sent to Bank" },
    { code: "028", desc: "Invalid" },
    { code: "029", desc: "Failed" },
    { code: "030", desc: "Settled" },
    { code: "031", desc: "Refund Captured" },
    { code: "300", desc: "Invalid Request" },
    { code: "900", desc: "Internal system error" },
    { code: "999", desc: "Unknown Error" }
  ],

  TAP_EXTENSIVE: [
    { code: "000", desc: "Captured" },
    { code: "001", desc: "Authorized" },
    { code: "100", desc: "Initiated" },
    { code: "200", desc: "In Progress" },
    { code: "301", desc: "Abandoned" },
    { code: "302", desc: "Canceled" },
    { code: "303", desc: "Deferred" },
    { code: "304", desc: "Expired" },
    { code: "401", desc: "Failed" },
    { code: "402", desc: "Failed, Invalid Parameter" },
    { code: "403", desc: "Failed, Duplicate" },
    { code: "404", desc: "Failed, Locked" },
    { code: "405", desc: "Failed, Invalid Card No" },
    { code: "406", desc: "Failed, Invalid Expiry" },
    { code: "407", desc: "Failed, Expired Card" },
    { code: "408", desc: "Failed, Unspecified Failure" },
    { code: "501", desc: "Declined" },
    { code: "502", desc: "Declined, Incorrect CSC/CVV" },
    { code: "503", desc: "Declined, 3D Security - Incorrect" },
    { code: "504", desc: "Declined, 3D Security - Card not Enrolled" },
    { code: "505", desc: "Declined, Insufficient Funds" },
    { code: "506", desc: "Declined, Transaction Type Not Supported" },
    { code: "507", desc: "Declined, Card Issuer" },
    { code: "508", desc: "Declined, Card Issuer - No Reply" },
    { code: "509", desc: "Declined, Card Issuer - Do not Contact" },
    { code: "510", desc: "Declined, Card Issuer - Referral Response" },
    { code: "511", desc: "Declined, Card Issuer - Error" },
    { code: "512", desc: "Declined, Not Authenticated" },
    { code: "513", desc: "Declined, Card Acquirer - Error" },
    { code: "514", desc: "Declined, Card Issuer - Risk Check" },
    { code: "515", desc: "Declined, Tap" },
    { code: "601", desc: "Void" },
    { code: "701", desc: "Restricted" },
    { code: "702", desc: "Restricted, Retry Limit Exceeded" },
    { code: "703", desc: "Restricted, Bank" },
    { code: "704", desc: "Restricted, Tap" },
    { code: "801", desc: "Timed Out" },
    { code: "901", desc: "Unknown" }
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
    { code: "REFUND_PENDING", desc: "Refund Pending" },
    {code: "AUTO_REFUNDED",desc:"Auto Refunded"}
  ],

  URBANLEDGER_STANDARD: [
    { code: "Order Session Created", desc: "Pending" },
    { code: "Pending", desc: "Pending" },
    { code: "Authorized", desc: "Authorized" },
    { code: "Card Declined", desc: "Card Declined" },
    { code: "Declined", desc: "Declined" },
    { code: "Refund Pending", desc: "Refund Pending" },
    { code: "Refunded", desc: "Refunded" },
    { code: "Voided", desc: "Voided" },
    { code: "Void Pending", desc: "Void Pending" },
    { code: "Captured", desc: "Captured" },
    { code: "Payment refunded successfully", desc: "Refunded" }
  ],

  THEMAP_STANDARD: [
    { code: "3DS pre-authorization", desc: "Success" },
    { code: "Authorization", desc: "Authorization" },
    { code: "Authorized", desc: "Authorized" },
    { code: "Cancel", desc: "Cancel" },
    { code: "Canceled", desc: "Canceled" },
    { code: "Voided", desc: "Voided" },
    { code: "WRONG_PHONE", desc: "WRONG_PHONE" },
    { code: "WRONG_PAY_INFO", desc: "WRONG_PAY_INFO" },
    { code: "WRONG_PARAMS", desc: "WRONG_PARAMS" },
    { code: "WRONG_CURRENCY", desc: "WRONG_CURRENCY" },
    { code: "QR_EXPIRED", desc: "QR_EXPIRED" },
    { code: "ORDER_NOT_FOUND", desc: "ORDER_NOT_FOUND" },
    { code: "MERCHANT_NOT_FOUND", desc: "MERCHANT_NOT_FOUND" },
    { code: "INTERNAL_ERROR", desc: "INTERNAL_ERROR" },
    { code: "DUPLICATE_TERMINAL", desc: "DUPLICATE_TERMINAL" },
    { code: "REFUNDED", desc: "REFUNDED" },
    { code: "REFUND_FAILED", desc: "REFUND_FAILED" },
    { code: "PARTIAL_REFUNDED", desc: "PARTIAL_REFUNDED" }
  ],

  // Nuvei (ex-SafeCharge) — one set shared by the Cashier hosted page
  // (non-seamless) and the REST Direct API (seamless). Both flows sit on the same
  // gateway and share one transaction vocabulary, so one set covers both; see
  // acquirers/nuvei/utils/nuveiProtocol.js in payflow_new_hostpage.
  //
  // Codes are grouped by the plane they arrive on, in the same precedence
  // classifyNuveiFailure() reads them:
  //   gwErrorCode            - the gateway/bank verdict
  //   errCode + reason       - the request itself was rejected by the API
  //   transactionStatus/Status - the outcome word (REST response and DMN)
  //
  // Nuvei's granular gwExtendedErrorCode filter codes are deliberately NOT merged
  // in: they reuse the same 1101-1140 numbers as errCode with entirely different
  // meanings (errCode 1001 is "Invalid checksum", filter 1001 is "Invalid
  // Expiration Date"), and this map is keyed on the code alone. The errCode plane
  // wins because that is the one both clients report as error_code.
  //
  // The errCode list is the subset a live card flow on the Cashier / Direct API
  // actually returns. Nuvei documents ~130 more (payouts, POS, installments,
  // rebilling, AFT/OCT); they are omitted because every entry here becomes one
  // row an admin must map by hand in Acquirer Config > status mapping.
  NUVEI_EXTENSIVE: [
    // transactionStatus (REST) / Status (DMN) — what both clients branch on.
    { code: "APPROVED", desc: "Success (approved)" },
    { code: "SUCCESS", desc: "Success (DMN fiscal transaction successful)" },
    { code: "OK", desc: "Success (Cashier DMN ppp_status)" },
    { code: "PENDING", desc: "Pending (awaiting issuer / APM provider)" },
    { code: "IN_PROGRESS", desc: "Pending (in flight)" },
    { code: "REDIRECT", desc: "Pending (APM / 3DS redirect required)" },
    { code: "UPDATE", desc: "Pending (DMN status update, bank transfers)" },
    { code: "DECLINED", desc: "Failed (declined by issuer or gateway)" },
    { code: "ERROR", desc: "Failed (gateway or request error)" },
    { code: "FAIL", desc: "Failed (Cashier DMN ppp_status)" },
    { code: "FAILED", desc: "Failed" },
    // gwErrorCode — gateway / bank plane.
    { code: "0", desc: "Success (no gateway error)" },
    { code: "-1", desc: "Failed (declined at gateway / bank)" },
    // errCode — the API rejected the request (configuration or field level).
    { code: "1000", desc: "Failed (General error)" },
    { code: "1001", desc: "Failed (Invalid checksum)" },
    { code: "1004", desc: "Failed (Missing or invalid CardData data)" },
    { code: "1007", desc: "Failed (Invalid name on card)" },
    { code: "1013", desc: "Failed (Invalid merchant ID)" },
    { code: "1021", desc: "Failed (Invalid timestamp)" },
    { code: "1022", desc: "Failed (Invalid merchant site ID)" },
    { code: "1028", desc: "Failed (Invalid card issuer)" },
    { code: "1029", desc: "Failed (Invalid expired date)" },
    { code: "1038", desc: "Failed (Communication error)" },
    { code: "1040", desc: "Failed (Invalid or missing amount)" },
    { code: "1041", desc: "Failed (Invalid or missing amount currency)" },
    { code: "1057", desc: "Failed (Invalid order ID)" },
    { code: "1060", desc: "Failed (Missing or invalid payment data)" },
    { code: "1062", desc: "Failed (Invalid CVV)" },
    { code: "1063", desc: "Failed (Total amount does not match items amount sum)" },
    { code: "1064", desc: "Failed (Invalid session token - one order per session token)" },
    { code: "1066", desc: "Failed (Invalid request)" },
    { code: "1067", desc: "Failed (Invalid or missing transaction type)" },
    { code: "1068", desc: "Failed (Payment method is not enabled)" },
    { code: "1069", desc: "Failed (Session expired)" },
    { code: "1070", desc: "Failed (Currency not supported by the merchant payment option settings)" },
    { code: "1076", desc: "Failed (Unsupported payment method)" },
    { code: "1081", desc: "Failed (IP address is blocked)" },
    { code: "1087", desc: "Failed (Invalid request xss content)" },
    { code: "1089", desc: "Failed (There is another transaction with this clientRequestId)" },
    { code: "1091", desc: "Failed (Transaction was processed by another merchant or merchant site)" },
    { code: "1092", desc: "Failed (Transaction does not support the requested operation)" },
    { code: "1132", desc: "Failed (Transaction has already been automatically settled)" },
    { code: "1140", desc: "Failed (No payment was performed during this session)" },
    { code: "1182", desc: "Failed (Transaction must be sent as 3D Secure)" },
    { code: "1276", desc: "Failed (Authentication request could not be completed - timeout)" },
    { code: "1278", desc: "Failed (Authentication expired, new initPayment required)" },
    { code: "1281", desc: "Failed (Authentication has not completed)" },
    { code: "1282", desc: "Failed (Authentication failed)" },
    { code: "1285", desc: "Refund failed (Exceeding refund time frame)" },
    { code: "1293", desc: "Failed (Temporary technical malfunction in 3DS 2.0, retry)" },
    { code: "2001", desc: "Failed (Requested acquirer bank is temporarily unavailable)" },
    { code: "3004", desc: "Refund failed (Transaction has already been reversed)" },
    { code: "3005", desc: "Refund failed (Transaction is not approved)" },
    { code: "3504", desc: "Failed (Transaction already settled)" },
    { code: "3506", desc: "Failed (TransactionID is wrong or does not exist)" }
  ]
};

module.exports = {
  "eazypay.seamless": {
    "title": "eazypay seamles",
    "credentials": [
      "APP_ID",
      "SALT",
      "NOTE",
      "API_URL",
      "SECRET",
      "MID",
      "STATUS_SECRET",
      "STATUS_URL",
      "QR_URL"
    ],
    "statusCodes": STATUS_CODES.BASIC_SUCCESS_PENDING_FAILED
  },
  "eazypay.seamlessqr": {
    "title": "Eazypay QR seamles",
    "credentials": [
      "APP_ID",
      "SALT",
      "NOTE",
      "API_URL",
      "SECRET",
      "MID",
      "STATUS_SECRET",
      "STATUS_URL"
    ],
    "statusCodes": STATUS_CODES.BASIC_SUCCESS_PENDING_FAILED
  },
  "paymentrush.nonseamless": {
    "title": "Paymentrush",
    "credentials": [
      "API_URL",
      "SECRET",
      "MID",
      "STATUS_CHECK_API"
    ],
    "statusCodes": [{
      "code": "Successful",
      "desc": "Success"
    },
    {
      "code": "PENDING",
      "desc": "FAILED"
    },
    {
      "code": "Failed",
      "desc": "FAILED"
    },
    {
      "code": "FAILED",
      "desc": "FAILED"
    }
    ]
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
    "statusCodes": STATUS_CODES.RAZORPAY_STANDARD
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
    "statusCodes": STATUS_CODES.RAZORPAY_STANDARD
  },
  "paytm.nonseamless": {
    "title": "PayTM Nonseamless",
    "credentials": [
      "MID",
      "SECRET_KEY"
    ],
    "statusCodes": STATUS_CODES.PAYTM_STANDARD
  },
  "paytm.seamless": {
    "title": "PayTM Seamless",
    "credentials": [
      "MID",
      "SECRET_KEY",
      "Website",
      "API_HOST"
    ],
    "statusCodes": STATUS_CODES.PAYTM_STANDARD
  },
  "step2pay.seamless": {
    "title": "Step2pay Seamless",
    "credentials": [
      "EMAIL",
      "PASSWORD",
      "API_URL"
    ],
    "statusCodes": [{
      "code": "SUCCESS",
      "desc": "SUCCESS"
    },
    {
      "code": "FAILED",
      "desc": "FAILED"
    }
    ]
  },
  "paytm.qrcode": {
    "title": "PayTM QR Code",
    "credentials": [
      "MID",
      "SECRET_KEY",
      "Website",
      "API_HOST"
    ],
    "statusCodes": STATUS_CODES.PAYTM_STANDARD
  },
  "getepay.seamless": {
    "title": "GetePay Seamless",
    "credentials": [
      "PASSWORD",
      "MID"
    ],
    "statusCodes": STATUS_CODES.GETEPAY_STANDARD
  },
  "getepay.nonseamless": {
    "title": "GetePay NonSeamless",
    "credentials": [
      "PASSWORD",
      "MID"
    ],
    "statusCodes": STATUS_CODES.GETEPAY_STANDARD
  },
  "payg.seamless": {
    "title": "PayG Seamless",
    "credentials": [
      "MERCHANT_KEY",
      "AUTH_KEY",
      "AUTH_TOKEN",
      "ORDER_STATUS_URL"
    ],
    "statusCodes": STATUS_CODES.PAYG_EXTENSIVE
  },
  "payg.nonseamless": {
    "title": "PayG Nonseamless",
    "credentials": [
      "MERCHANT_KEY",
      "AUTH_KEY",
      "AUTH_TOKEN",
      "ORDER_STATUS_URL"
    ],
    "statusCodes": STATUS_CODES.PAYG_EXTENSIVE
  },
  "letzpay.seamless": {
    "title": "LetzPay Seamless",
    "credentials": [
      "ORDER_URL",
      "ORDER_STATUS_URL",
      "PAY_ID",
      "SALT",
      "ENC_KEY"
    ],
    "statusCodes": STATUS_CODES.LETZPAY_STANDARD
  },
  "letzpay.nonseamless": {
    "title": "LetzPay Non-seamless",
    "credentials": [
      "ORDER_URL",
      "ORDER_STATUS_URL",
      "PAY_ID",
      "SALT",
      "ENC_KEY"
    ],
    "statusCodes": [{
      "code": "000",
      "desc": "Success"
    },
    {
      "code": "001",
      "desc": "Acquirer Error"
    },
    {
      "code": "002",
      "desc": "Denied"
    },
    {
      "code": "003",
      "desc": "Timeout"
    },
    {
      "code": "004",
      "desc": "Declined"
    },
    {
      "code": "005",
      "desc": "Authentication not available"
    },
    {
      "code": "006",
      "desc": "Transaction processing"
    },
    {
      "code": "007",
      "desc": "Rejected by acquirer"
    },
    {
      "code": "008",
      "desc": "Duplicate"
    },

    {
      "code": "009",
      "desc": "Response signature did not match"
    },
    {
      "code": "010",
      "desc": "Cancelled by user"
    },
    {
      "code": "011",
      "desc": "Authorization success but error processing recurring payment"
    },
    {
      "code": "012",
      "desc": "Denied due to fraud detection"
    },
    {
      "code": "013",
      "desc": "Total refund amount greater than sale amount"
    },
    {
      "code": "014",
      "desc": "Refund Amount should be less than today’s Captured Amount"
    },
    {
      "code": "015",
      "desc": "Transaction not found"
    },
    {
      "code": "300",
      "desc": "Invalid Request"
    },
    {
      "code": "900",
      "desc": "Internal system error"
    },
    {
      "code": "999",
      "desc": "Unknown Error"
    }
    ]
  },
  "test.seamless": {
    "title": "TestPay Seamless",
    "credentials": [
      "PAY_ID",
      "NOTE"
    ],
    "statusCodes": [{
      "code": "C",
      "desc": "Success"
    },
    {
      "code": "F",
      "desc": "Failed"
    }
    ]
  },
  "sabpaisa.nonseamless": {
    "title": "SABPAISA NonSeamless",
    "credentials": [
      "Client_Code",
      "Username",
      "Password",
      "Authentication_Key",
      "Authentication_IV",
      "URL",
      "STATUS_URL"
    ],
    "statusCodes": STATUS_CODES.SABPAISA_STANDARD
  },
  "sabpaisa.seamless": {
    "title": "SABPAISA Seamless",
    "credentials": [
      "Client_Code",
      "Username",
      "Password",
      "Authentication_Key",
      "Authentication_IV",
      "URL",
      "status_check_url"
    ],
    "statusCodes": STATUS_CODES.SABPAISA_STANDARD
  },
  "payu.seamless": {
    "title": "PayU Seamless",
    "credentials": [
      "MID", "SALT", "PAYMENT_URL", "STATUS_URL"
    ],
    "statusCodes": STATUS_CODES.PAYU_STANDARD
  },
  "upigateway.seamless": {
    "title": "UPI Gateway Seamless",
    "credentials": [
      "KEY", "SALT"
    ],
    "statusCodes": [{
      "code": "success",
      "desc": "Success"
    },
    {
      "code": "pending",
      "desc": "cancelled"
    },
    {
      "code": "failure",
      "desc": "Failed"
    },
    {
      "code": "fail",
      "desc": "Failed"
    },
    {
      "code": "failed",
      "desc": "Failed"
    }
    ]
  },
  "inhouseupi.seamless": {
    "title": "In-House UPI QR Code",
    "credentials": [
      "UPI_CODE", "NAME", "CATEGORY"
    ],
    "statusCodes": [{
      "code": "success",
      "desc": "Success"
    },
    {
      "code": "pending",
      "desc": "cancelled"
    },
    {
      "code": "failed",
      "desc": "Failed"
    }
    ]
  },
  "qikpay.seamless": {
    "title": "QikPay Seamless",
    "credentials": [
      "PAYID", "SALT", "SECRETKEY", "URL", "STATUS_CHECK_URL"
    ],
    "statusCodes": STATUS_CODES.QIKPAY_APEXPAY_STANDARD
  },
  "apexpay.seamless": {
    "title": "ApexPay Seamless",
    "credentials": [
      "PAYID", "SALT", "SECRETKEY", "URL", "STATUS_CHECK_URL"
    ],
    "statusCodes": STATUS_CODES.QIKPAY_APEXPAY_STANDARD
  },
  "paykaroo.seamless": {
    "title": "PayKaroo Seamless",
    "credentials": [
      "APP_ID", "SALT", "PRODUCT_DESC", "SECRET_KEY", "API_URL", "CHECK_STATUS_URL", "SALE"
    ],
    "statusCodes": [{
      "code": "400",
      "desc": "Success"
    },
    {
      "code": "403",
      "desc": "DECLINED"
    },
    {
      "code": "402",
      "desc": "ACQUIRER_ERROR"
    },
    {
      "code": "403",
      "desc": "DENIED"
    },
    {
      "code": "404",
      "desc": "TIMEOUT"
    },
    {
      "code": "411",
      "desc": "AUTHENTICATION_UNAVAILABLE"
    },
    {
      "code": "501",
      "desc": "PROCESSING"
    },
    {
      "code": "500",
      "desc": "REJECTED"
    },
    {
      "code": "408",
      "desc": "DUPLICATE"
    },
    {
      "code": "502",
      "desc": "SIGNATURE_MISMATCH"
    },
    {
      "code": "410",
      "desc": "CANCELLED"
    },
    {
      "code": "403",
      "desc": "DENIED_BY_RISK"
    },
    {
      "code": "300",
      "desc": "INVALID_REQUEST"
    },
    {
      "code": "400",
      "desc": "REFUND_INSUFFICIENT_BALANCE"
    },
    {
      "code": "400",
      "desc": "TXN_FAILED"
    },
    {
      "code": "501",
      "desc": "SENT_TO_BANK"
    },
    {
      "code": "400",
      "desc": "FAILED_AT_ACQUIRER"
    },
    {
      "code": "300",
      "desc": "VALIDATION_FAILED"
    },
    {
      "code": "300",
      "desc": "PAYMENT_OPTION_NOT_SUPPORTED"
    }
    ]
  },
  "mastercard.nonseamless": {
    "title": "Mastercard Non-Seamless",
    "credentials": [
      "MID", "PASSWORD", "URL", "STATUS_URL", "ORDER_URL", "NAME", "THREE_DS"
    ],
    "statusCodes": STATUS_CODES.MASTERCARD_STANDARD
  },
  "atom.seamless": {
    "title": "Atom Seamless",
    "credentials": [
      "LOGIN_ID", "PASSWORD", "PRODUCT_ID", "REQUEST_HASH_KEY", "RESPONSE_HASH_KEY", "REQUEST_IV_SALT", "RESPONSE_IV_SALT", "ENC_REQUEST_KEY", "ENC_RESPONSE_KEY", "URL"
    ],
    "statusCodes": [{
      "code": "001",
      "desc": "Success"
    },
    {
      "code": "010",
      "desc": "INITIATED"
    },
    {
      "code": "002",
      "desc": "FAILED"
    },
    {
      "code": "003",
      "desc": "INVALID_DATE_FORMAT"
    },
    {
      "code": "004",
      "desc": "AUTO_REVERSAL"
    },
    {
      "code": "005",
      "desc": "FORCE_SUCCESS"
    },
    {
      "code": "006",
      "desc": "INVILIT_DATA"
    },
    {
      "code": "007",
      "desc": "PENDING_FROM_BANK"
    },
    {
      "code": "008",
      "desc": "CHALLAN_GENERATED"
    }
    ]
  },

  "cashfree.seamless": {
    "title": "Cashfree Seamless",
    "credentials": [
      "APP_ID",
      "SECRET_KEY",
      "URL",
      "x-client-id",
      "x-client-secret"

    ],
    "statusCodes": [{
      "code": "SUCCESS",
      "desc": "Success"
    },
    {
      "code": "FAILED",
      "desc": "Failed"
    },
    {
      "code": "USER_DROPPED",
      "desc": "Pending"
    },

    ]
  },

  "airpay.nonseamless": {
    "title": "Airpay Non-Seamless",
    "credentials": [
      "MID", "PASSWORD", "STATUS_URL", "ORDER_URL"
    ],
    "statusCodes": STATUS_CODES.AIRPAY_STANDARD
  },
  "smartpay.seamless": {
    "title": "SmartPayCode Seamless",
    "credentials": [
      "MID",
      "API_TOKEN",
      "URL",
      "STATUS_URL",
      "VPA",
      "UPI_CODE",
      "NAME"
    ],
    "statusCodes": [{
      "code": "SUCCESS",
      "desc": "Success"
    },
    {
      "code": "FAILED",
      "desc": ""
    },
    {
      "code": "PENDING",
      "desc": "Pending"
    },
    {
      "code": "EXCEPTION",
      "desc": "Failed"
    },

    ]
  },
  "mastercard.seamless": {
    "title": "Mastercard Seamless",
    "credentials": [
      "MID", "PASSWORD", "URL", "STATUS_URL", "ORDER_URL", "NAME", "THREE_DS"
    ],
    "statusCodes": STATUS_CODES.MASTERCARD_STANDARD
  },
  "payway.seamless": {
    "title": "Payway Seamless",
    "credentials": [
      "API_KEY", "STATUS_URL", "ORDER_URL", "MERCHANT_ID", "REMARK"
    ],
    "statusCodes": [{
      "code": "0",
      "desc": "SUCCESS"
    },
    {
      "code": "2",
      "desc": "PENDING"
    },
    {
      "code": "1",
      "desc": "FAILED"
    },
    {
      "code": "3",
      "desc": "EXCEPTION"
    }
    ]
  },
  "paisagate.seamless": {
    "title": "Paisagate Seamless",
    "credentials": [
      "API_KEY", "STATUS_URL", "ORDER_URL", "SALT", "MERCHANT_ID", "RUMMY_ORDER_URL"
    ],
    "statusCodes": STATUS_CODES.PAISAGATE_EXTENSIVE
  },
  "qpay.seamless": {
    "title": "Qpay Seamless",
    "credentials": [
      "CLIENT_ID",
      "USER_ID",
      "API_KEY",
      "SALT",
      "ORDER_URL",
      "STATUS_URL"
    ],
    "statusCodes": [{
      "code": "INF0000",
      "desc": "Success"
    }]
  },
  "paisagate.upi-seamless": {
    "title": "Paisagate UPI-Seamless",
    "credentials": [
      "API_KEY", "STATUS_URL", "ORDER_URL", "SALT", "MERCHANT_ID", "RUMMY_ORDER_URL"
    ],
    "statusCodes": STATUS_CODES.PAISAGATE_EXTENSIVE

  },
  "nimbble.seamless": {
    "title": "Nimbble Seamless",
    "credentials": [
      "ACCESS_KEY",
      "ACCESS_SECRET",
      "BASE_URL "
    ],
    "statusCodes": [{
      "code": "Succeeded",
      "desc": "Succeeded"
    }, {
      "code": "Failed",
      "desc": "Failed"
    }, {
      "code": "Pending",
      "desc": "Pending"
    }]
  },
  "letspe.seamless": {
    "title": "LetsPe Seamless",
    "credentials": [
      "API_TOKEN",
      "WEBSITE_ID",
      "ORDER_URL",
      "STATUS_URL"
    ],
    "statusCodes": [{
      "code": "Success",
      "desc": "Success"
    }, {
      "code": "Failed",
      "desc": "Failed"
    }, {
      "code": "Pending",
      "desc": "Pending"
    }]
  },
    "stripe.nonseamless": {
    "title": "Stripe NonSeamless",
    "credentials": [
      "SECRET_KEY",
      "PRIMARY_KEY",
      "CHECKOUT_URL",
      "THREE_DS",
      "API_VERSION",
      "STATUS_URL",
      "REFUND_URL",
      "WEBHOOK_SECRET"
    ],
    "statusCodes": [{
      "code": "succeeded",
      "desc": "Success"
    }, {
      "code": "Failed",
      "desc": "Failed"
    }, {
      "code": "requires_capture",
      "desc": "requires_capture"
    }]
  },
  "stripe.seamless": {
    "title": "Stripe Seamless",
    "credentials": [
      "SECRET_KEY",
      "PRIMARY_KEY",
      "CHECKOUT_URL",
      "THREE_DS",
      "API_VERSION",
      "STATUS_URL",
      "REFUND_URL",
      "WEBHOOK_SECRET"
    ],
    "statusCodes": [{
      "code": "succeeded",
      "desc": "Success"
    }, {
      "code": "Failed",
      "desc": "Failed"
    }, {
      "code": "requires_capture",
      "desc": "requires_capture"
    }]
  },
  "airpay.seamless": {
    "title": "AirPay Seamless",
    "credentials": [
      "MERCHANT_ID",
      "USER_NAME",
      "PASSWORD",
      "SECRET",
      "URL",
      "STATUS_URL"
    ],
    "statusCodes": STATUS_CODES.AIRPAY_STANDARD
  },
  "swipelinc.nonseamless": {
    "title": "Swipelinc NonSeamless",
    "credentials": [
      "MERCHANT_ID",
      "TERMINAL_ID",
      "SECRET_KEY",
      "URL",
      "STATUS_URL"
    ],
    "statusCodes": [{
      "code": "Success",
      "desc": "Success"
    }, {
      "code": "199",
      "desc": "Fail"
    }, {
      "code": "198",
      "desc": "Acquirer Error"
    }, {
      "code": "197",
      "desc": "Rejected by acquirer"
    },
    {
      "code": "195",
      "desc": "Transaction processing"
    },
    {
      "code": "194",
      "desc": "Declined"
    },
    {
      "code": "193",
      "desc": "Authorization success but error processing recurring payment"
    }
    ]
  },
  "paidpay.seamless": {
    "title": "PaidPay Seamless",
    "credentials": [
      "API_KEY",
      "SALT",
      "URL",
      "STATUS_URL"
    ],
    "statusCodes": [{
      "code": "Success",
      "desc": "Success"
    }, {
      "code": "Fail",
      "desc": "Fail"
    }]
  },
  "payaid.seamless": {
    "title": "PayAid Seamless",
    "credentials": [
      "API_KEY", "STATUS_URL", "ORDER_URL", "SALT", "MERCHANT_ID", "RUMMY_ORDER_URL"
    ],
    "statusCodes": STATUS_CODES.PAISAGATE_EXTENSIVE
  },
  "payaid.nonseamless": {
    "title": "PayAid NonSeamless",
    "credentials": [
      "API_KEY", "STATUS_URL", "ORDER_URL", "SALT", "MODE", "RUMMY_ORDER_URL"
    ],
    "statusCodes": STATUS_CODES.PAISAGATE_EXTENSIVE
  },
  "icici.seamless": {
    "title": "ICICI Seamless",
    "credentials": [
      "CHANNEL_CODE",
      "PROFILE_ID",
      "ACCOUNT_PROVIDER",
      "ACCOUNT_NO",
      "IFSC",
      "ACCOUNT_TYPE",
      "URL",
      "STATUS_URL"
    ],
    "statusCodes": [{
      "code": "0",
      "desc": "Success"
    }, {
      "code": "1",
      "desc": "Fail"
    }]
  },
  "neokred.seamless": {
    "title": "NEOKRED Seamless",
    "credentials": [
      "EMAIL",
      "PASSWORD",
      "CLIENT_HASH_ID",
      "ACCOUNT_ID",
      "URL",
      "STATUS_URL"
    ],
    "statusCodes": [{
      "code": "0",
      "desc": "Success"
    }, {
      "code": "1",
      "desc": "Fail"
    }]
  },
  "otto.nonseamless": {
    "title": "OTTO Non Seamless",
    "credentials": [
      "GATEWAY_CODE",
      "USERNAME",
      "PASSWORD",
      "URL",
      "STATUS_URL",
      "AUTHORIZATION"
    ],
    "statusCodes": [{
      "code": "CAPTURED",
      "desc": "Success"
    }, {
      "code": "success",
      "desc": "success"
    },
    {
      "code": "pending",
      "desc": "pending"
    }, {
      "code": "failed",
      "desc": "failed"
    }, {
      "code": "canceled",
      "desc": "canceled"
    }, {
      "code": "error",
      "desc": "error"
    },
    {
      "code": "created",
      "desc": "created"
    }
    ]
  },
  "eazypay.nonseamless": {
    "title": "Eazypay Non Seamles",
    "credentials": [
      "APP_ID",
      "SALT",
      "NOTE",
      "API_URL",
      "SECRET",
      "MID",
      "STATUS_SECRET",
      "STATUS_URL",
      "QR_URL"
    ],
    "statusCodes": STATUS_CODES.BASIC_SUCCESS_PENDING_FAILED
  },
  "fridypay.seamless": {
    "title": "FridyPay Seamless",
    "credentials": [
      "USER_NAME",
      "PASSWORD",
      "CLIENT_ID",
      "CLIENT_SECRET",
      "STATUS_VPA",
      "URL",
      "STATUS_URL"
    ],
    "statusCodes": [{
      "code": "SUCCESS",
      "desc": "Success"
    }, {
      "code": "FAILED",
      "desc": "Fail"
    }, {
      "code": "UNAUTHORISED",
      "desc": "UNAUTHORISED"
    }, {
      "code": "MISSING_PARAMETER",
      "desc": "MISSING_PARAMETER"
    }, {
      "code": "CONNECTION_TIMEOUT",
      "desc": "CONNECTION_TIMEOUT"
    }, {
      "code": "SOMETHING_WENT_WRONG",
      "desc": "SOMETHING_WENT_WRONG"
    }]
  },
  "gizmope.seamless": {
    "title": "Gizmope Seamless",
    "credentials": [
      "MID",
      "APP_NAME",
      "KEY",
      "IV",
      "URL",
      "STATUS_URL"
    ],
    "statusCodes": [{
      "code": "01",
      "desc": "Success"
    }, {
      "code": "1301",
      "desc": "Fail"
    }, {
      "code": "1206",
      "desc": "Merchant key not found/valid"
    }, {
      "code": "1207",
      "desc": "Duplicate Transaction Id."
    }, {
      "code": "1001",
      "desc": "Missing Application Name"
    }, {
      "code": "1002",
      "desc": "Application Name is invalid"
    }, {
      "code": "1003",
      "desc": "Missing Application User Name"
    }, {
      "code": "4001",
      "desc": "Invalid/Null Payment Object"
    }, {
      "code": "4002",
      "desc": "Amount should be greater than 0"
    }, {
      "code": "4003",
      "desc": "plutusTxnIdentifier is invalid"
    }, {
      "code": "4006",
      "desc": "Amount is invalid"
    }, {
      "code": "4008",
      "desc": "Currency is invalid"
    }, {
      "code": "4009",
      "desc": "Transaction Identifier is invalid"
    }]
  },
  "tatanue.seamless": {
    "title": "TataNeu Seamless",
    "credentials": [
      "CUST_PHONE_API",
      "CLIENT_ID",
      "VERIFY_PHONE_OTP_API",
      "ACCESS_CUST_TOKEN_API",
      "CLIENT_SECRET",
      "REDEEM_NEU_POINTS_API",
      "STORE_ID"
    ],
    "statusCodes": [{
      "code": "01",
      "desc": "Success"
    }, {
      "code": "1301",
      "desc": "Fail"
    }, {
      "code": "1206",
      "desc": "Merchant key not found/valid"
    }, {
      "code": "1207",
      "desc": "Duplicate Transaction Id."
    }, {
      "code": "1001",
      "desc": "Missing Application Name"
    }, {
      "code": "1002",
      "desc": "Application Name is invalid"
    }, {
      "code": "1003",
      "desc": "Missing Application User Name"
    }, {
      "code": "4001",
      "desc": "Invalid/Null Payment Object"
    }, {
      "code": "4002",
      "desc": "Amount should be greater than 0"
    }, {
      "code": "4003",
      "desc": "plutusTxnIdentifier is invalid"
    }, {
      "code": "4006",
      "desc": "Amount is invalid"
    }, {
      "code": "4008",
      "desc": "Currency is invalid"
    }, {
      "code": "4009",
      "desc": "Transaction Identifier is invalid"
    }]
  },

  "sellonboard.nonseamless": {
    "title": "Sellonboard Non Seamles",
    "credentials": [
      "EMAIL",
      "PASSWORD",
      "API_URL",
      "STATUS_URL",
      "PAYMENT_URL"
    ],
    "statusCodes": [{
      "code": "1",
      "desc": "Awaiting payment"
    },
    {
      "code": "2",
      "desc": "Paid"
    },
    {
      "code": "3",
      "desc": "Cancelled"
    },
    {
      "code": "4",
      "desc": "Refunded"
    },
    {
      "code": "5",
      "desc": "Partially refunded"
    },
    {
      "code": "6",
      "desc": "Incomplete"
    },
    {
      "code": "7",
      "desc": "Failed"
    },
    {
      "code": "8",
      "desc": "Partially paid"
    }
    ]
  },
  "finsol.seamless": {
    "title": "Finsol Seamles",
    "credentials": [
      "APP_ID",
      "SECRET_KEY",
      "API_URL",
      "STATUS_URL"
    ],
    "statusCodes": [{
      "code": "000",
      "desc": "SUCCESS"
    },
    {
      "code": "001",
      "desc": "Transaction initiated"
    },
    {
      "code": "002",
      "desc": "Transaction processing"
    },
    {
      "code": "003",
      "desc": "Transaction request sent to bank"
    },
    {
      "code": "004",
      "desc": "Transaction process timeout"
    },
    {
      "code": "005",
      "desc": "Declined"
    },
    {
      "code": "006",
      "desc": "Rejected by bank"
    },
    {
      "code": "007",
      "desc": "Invalid transaction request"
    },
    {
      "code": "008",
      "desc": "Invalid VPA"
    }, {
      "code": "009",
      "desc": "Duplicate order id"
    }, {
      "code": "010",
      "desc": "Abandoned by user"
    }, {
      "code": "011",
      "desc": "Cancelled by user"
    }, {
      "code": "012",
      "desc": "Denied by risk, Response signature did not match"
    }, {
      "code": "013",
      "desc": "Denied due to fraud detection"
    }, {
      "code": "014",
      "desc": "Transaction request failed"
    }, {
      "code": "015",
      "desc": "Failed at Bank"
    }
    ]
  },
  "timepay.seamless": {
    "title": "Timepay Seamles",
    "credentials": [
      "MID",
      "SID",
      "TID",
      "ENCRYPTION_KEY",
      "HEADER_KEY",
      "CHECKSUM_KEY",
      "MCC",
      "EXT_TRANSACTION_ID",
      "QR_URL",
      "STATUS_QR_URL"
    ],
    "statusCodes": [{
      "code": "SUCCESS",
      "desc": "SUCCESS"
    },
    {
      "code": "FAILURE",
      "desc": "Failure"
    },
    {
      "code": "PENDING",
      "desc": "Transaction processing"
    }
    ]
  },
  "cogentmind.seamless": {
    "title": "Cogentmind Seamles",
    "credentials": [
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
    "statusCodes": [{
      "code": "SUCCESS",
      "desc": "SUCCESS"
    },
    {
      "code": "FAIL",
      "desc": "Transaction is Fail"
    },
    {
      "code": "PENDING",
      "desc": "Transaction is pending"
    }
    ]
  },
  "cogentmind.nonseamless": {
    "title": "Cogentmind NonSeamles",
    "credentials": [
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
    "statusCodes": [{
      "code": "SUCCESS",
      "desc": "SUCCESS"
    },
    {
      "code": "FAIL",
      "desc": "Transaction is Fail"
    },
    {
      "code": "PENDING",
      "desc": "Transaction is pending"
    }
    ]
  },
  "instapay.seamless": {
    "title": "Instapay Seamless",
    "credentials": [
      "PAYID", "SALT", "SECRETKEY", "URL", "STATUS_CHECK_URL"
    ],
    "statusCodes": STATUS_CODES.QIKPAY_APEXPAY_STANDARD
  },
  "upithreesixtyfive.seamless": {
    "title": "UPI 365 Seamles",
    "credentials": [
      "USERNAME",
      "PASSWORD",
      "TOKEN",
      "QR_URL",
      "STATUS_URL",
      "VERSION"
    ],
    "statusCodes": [{
      "code": "success",
      "desc": "SUCCESS"
    },
    {
      "code": "failure",
      "desc": "FAIL"
    },
    {
      "code": "pending",
      "desc": "PENDING"
    }
    ]
  },
  "upithreesixtyfive.nonseamless": {
    "title": "UPI 365 Non Seamles",
    "credentials": [
      "USERNAME",
      "PASSWORD",
      "TOKEN",
      "QR_URL",
      "STATUS_URL",
      "VERSION"
    ],
    "statusCodes": [{
      "code": "success",
      "desc": "SUCCESS"
    },
    {
      "code": "failure",
      "desc": "FAIL"
    },
    {
      "code": "pending",
      "desc": "PENDING"
    }
    ]
  },
  "p2ptxn.nonseamless": {
    "title": "P2PTxn NonSeamles",
    "credentials": [
      "PAY_ID",
      "SALT",
      "PAYMENT_URL",
      "STATUS_URL"
    ],
    "statusCodes": STATUS_CODES.P2PTXN_STANDARD
  },
  "p2ptxn.seamless": {
    "title": "P2PTxn Seamles",
    "credentials": [
      "PAY_ID",
      "SALT",
      "PAYMENT_URL",
      "STATUS_URL"
    ],
    "statusCodes": STATUS_CODES.P2PTXN_STANDARD
  },
  "safexpay.nonseamless": {
    "title": "Safexpay Non Seamles",
    "credentials": [
      "MERCHANT_KEY",
      "MERCHANT_ID",
      "AGGREGATOR_ID",
      "QR_URL",
      "STATUS_URL"
    ],
    "statusCodes": [{
      "code": "Successful",
      "desc": "SUCCESS"
    },
    {
      "code": "Failed",
      "desc": "FAIL"
    },
    {
      "code": "Hold",
      "desc": "Hold"
    },
    {
      "code": "Pending",
      "desc": "Pending"
    }
    ]
  },
  "metapay.nonseamless": {
    "title": "Metapay Non Seamles",
    "credentials": [
      "API_KEY",
      "SECRET",
      "EWALLET",
      "URL",
      "STATUS_URL"
    ],
    "statusCodes": [{
      "code": "Completed",
      "desc": "SUCCESS"
    },
    {
      "code": "Initiated",
      "desc": "Pending"
    }
    ]
  },
  "safexpay.seamless": {
    "title": "Safexpay Seamles",
    "credentials": [
      "MERCHANT_KEY",
      "MERCHANT_ID",
      "AGGREGATOR_ID",
      "QR_URL",
      "STATUS_URL"
    ],
    "statusCodes": [{
      "code": "Successful",
      "desc": "SUCCESS"
    },
    {
      "code": "Failed",
      "desc": "FAIL"
    },
    {
      "code": "Hold",
      "desc": "Hold"
    },
    {
      "code": "Pending",
      "desc": "Pending"
    }
    ]
  },
  "tpaysol.seamless": {
    "title": "TPaySol Seamles",
    "credentials": [
      "PAYID",
      "SALT",
      "QR_URL",
      "STATUS_URL"
    ],
    "statusCodes": [{
      "code": "Captured",
      "desc": "SUCCESS"
    }]
  },
  "finxpay.nonseamless": {
    "title": "FinxPay Non Seamles",
    "credentials": [
      "KEY_ID",
      "SECRET_KEY",
      "REQ_HASH_KEY",
      "REQ_SALT",
      "AES_REQ_KEY",
      "URL",
      "STATUS_URL",
      "PRODUCT_ID",
      "RESPONSE_HASH_KEY",
      "RESPONSE_SALT",
      "AES_RES_KEY"
    ],
    "statusCodes": [{
      "code": "200",
      "desc": "Success"
    }, {
      "code": "400",
      "desc": "Transaction in Process"
    }, {
      "code": "402",
      "desc": "Cancel Transaction"
    }]
  },
  "trustlypay.nonseamless": {
    "title": "TrustlyPay Non Seamles",
    "credentials": [
      "KEY_ID",
      "SECRET_KEY",
      "REQ_HASH_KEY",
      "REQ_SALT",
      "AES_REQ_KEY",
      "URL",
      "STATUS_URL",
      "PRODUCT_ID",
      "RESPONSE_HASH_KEY",
      "RESPONSE_SALT",
      "AES_RES_KEY"
    ],
    "statusCodes": [{
      "code": "200",
      "desc": "Success"
    }, {
      "code": "400",
      "desc": "Transaction in Process"
    }, {
      "code": "402",
      "desc": "Cancel Transaction"
    }]
  },
  "natpay.nonseamless": {
    "title": "Natpay Non Seamles",
    "credentials": [
      "TOKEN",
      "MERCHANT_ID",
      "URL",
      "STATUS_URL"
    ],
    "statusCodes": [{
      "code": "SUCCESS",
      "desc": "Success"
    }, {
      "code": "FAILED",
      "desc": "FAILED"
    }]
  },
  "p2payment.nonseamless": {
    "title": "P2Payment Non Seamless",
    "credentials": [
      "USERNAME",
      "PASSWORD",
      "ORDER_URL",
      "STATUS_URL",
      "LOGIN_URL"
    ],
    "statusCodes": [{
      "code": "SUCCESS",
      "desc": "Success"
    }, {
      "code": "FAILED",
      "desc": "FAILED"
    }]
  },
  "nexapay.nonseamless": {
    "title": "Nexapay Non-seamless",
    "credentials": [
      "ORDER_URL",
      "ORDER_STATUS_URL",
      "PAY_ID",
      "SALT",
      "ENC_KEY"
    ],
    "statusCodes": [{
      "code": "000",
      "desc": "Success"
    },
    {
      "code": "001",
      "desc": "Acquirer Error"
    },
    {
      "code": "002",
      "desc": "Denied"
    },
    {
      "code": "003",
      "desc": "Timeout"
    },
    {
      "code": "004",
      "desc": "Declined"
    },
    {
      "code": "005",
      "desc": "Authentication not available"
    },
    {
      "code": "006",
      "desc": "Transaction processing"
    },
    {
      "code": "007",
      "desc": "Rejected by acquirer"
    },
    {
      "code": "008",
      "desc": "Duplicate"
    },

    {
      "code": "009",
      "desc": "Response signature did not match"
    },
    {
      "code": "010",
      "desc": "Cancelled by user"
    },
    {
      "code": "011",
      "desc": "Authorization success but error processing recurring payment"
    },
    {
      "code": "012",
      "desc": "Denied due to fraud detection"
    },
    {
      "code": "013",
      "desc": "Total refund amount greater than sale amount"
    },
    {
      "code": "014",
      "desc": "Refund Amount should be less than today’s Captured Amount"
    },
    {
      "code": "015",
      "desc": "Transaction not found"
    },
    {
      "code": "300",
      "desc": "Invalid Request"
    },
    {
      "code": "900",
      "desc": "Internal system error"
    },
    {
      "code": "999",
      "desc": "Unknown Error"
    }
    ]
  },
  "payon.seamless": {
    "title": "PayOn Seamless",
    "credentials": [
      "ENTITY_ID",
      "AUTH_TOKEN",
      "ORDER_URL",
      "STATUS_URL",
    ],
    "statusCodes": [{
      "code": "000.000.000",
      "desc": "Transaction succeeded"
    }, {
      "code": "000.000.100",
      "desc": "successful request"
    }, {
      "code": "000.100.105",
      "desc": "Chargeback Representment is successful"
    }, {
      "code": "000.100.106",
      "desc": "Chargeback Representment cancellation is successful"
    }, {
      "code": "000.100.110",
      "desc": "Request successfully processed in 'Merchant in Integrator Test Mode'"
    }, {
      "code": "000.100.111",
      "desc": "Request successfully processed in 'Merchant in Validator Test Mode'"
    }, {
      "code": "000.100.112",
      "desc": "Request successfully processed in 'Merchant in Connector Test Mode'"
    }, {
      "code": "000.300.000",
      "desc": "Two-step transaction succeeded"
    }, {
      "code": "000.300.100",
      "desc": "Risk check successful"
    }, {
      "code": "000.300.101",
      "desc": "Risk bank account check successful"
    }, {
      "code": "000.300.102",
      "desc": "Risk report successful"
    }, {
      "code": "000.300.103",
      "desc": "Exemption check successful"
    }, {
      "code": "000.310.100",
      "desc": "Account updated"
    }, {
      "code": "000.310.101",
      "desc": "Account updated (Credit card expired)"
    }, {
      "code": "000.310.110",
      "desc": "No updates found, but account is valid"
    }, {
      "code": "000.400.110",
      "desc": "Authentication successful (frictionless flow)"
    }, {
      "code": "000.400.120",
      "desc": "Authentication successful (data only flow)"
    }, {
      "code": "000.600.000",
      "desc": "transaction succeeded due to external update"
    }, {
      "code": "000.400.000",
      "desc": "Transaction succeeded (please review manually due to fraud suspicion)"
    }, {
      "code": "000.400.010",
      "desc": "Transaction succeeded (please review manually due to AVS return code)"
    }, {
      "code": "000.400.020",
      "desc": "Transaction succeeded (please review manually due to CVV return code)"
    }, {
      "code": "000.400.040",
      "desc": "Transaction succeeded (please review manually due to amount mismatch)"
    }, {
      "code": "000.400.050",
      "desc": "Transaction succeeded (please review manually because transaction is pending)"
    }, {
      "code": "000.400.060",
      "desc": "Transaction succeeded (approved at merchant's risk)"
    }, {
      "code": "000.400.070",
      "desc": "Transaction succeeded (waiting for external risk review)"
    }, {
      "code": "000.400.080",
      "desc": "Transaction succeeded (please review manually because the service was unavailable)"
    }, {
      "code": "000.400.081",
      "desc": "transaction succeeded due to external update"
    }, {
      "code": "000.600.000",
      "desc": "Transaction succeeded (please review manually, as the risk status not available yet due network timeout)"
    }, {
      "code": "000.400.082",
      "desc": "Transaction succeeded (please review manually, as the risk status not available yet due processing timeout)"
    }, {
      "code": "000.400.090",
      "desc": "Transaction succeeded (please review manually due to external risk check)"
    }, {
      "code": "000.400.100",
      "desc": "Transaction succeeded, risk after payment rejected"
    }, {
      "code": "000.200.000",
      "desc": "transaction pending"
    }, {
      "code": "000.200.001",
      "desc": "Transaction pending for acquirer, the consumer is not present"
    }, {
      "code": "000.200.100",
      "desc": "successfully created checkout"
    }, {
      "code": "000.200.101",
      "desc": "successfully updated checkout"
    }, {
      "code": "000.200.102",
      "desc": "successfully deleted checkout"
    }, {
      "code": "000.200.103",
      "desc": "checkout is pending"
    }, {
      "code": "000.200.200",
      "desc": "Transaction initialized"
    }, {
      "code": "000.200.201",
      "desc": "QR Scanned/Link Clicked, waiting for the final authentication result"
    }, {
      "code": "100.400.500",
      "desc": "waiting for external risk"
    }, {
      "code": "800.400.500",
      "desc": "Waiting for confirmation of non-instant payment. Denied for now."
    }, {
      "code": "800.400.501",
      "desc": "Waiting for confirmation of non-instant debit. Denied for now."
    }, {
      "code": "800.400.502",
      "desc": "Waiting for confirmation of non-instant refund. Denied for now."
    }, {
      "code": "000.400.101",
      "desc": "card not participating/authentication unavailable"
    }]
  },
  "checkout.nonseamless": { // NOSONAR
    "title": "Checkout Nonseamless",
    "credentials": [ // NOSONAR
      "ACCESS_KEY_ID",
      "ACCESS_VALUE",
      "PUBLIC_API_KEY",
      "CHANNEL_ID",
      "TOKEN_URL",
      "ORDER_URL",
      "HOSTED_URL",
      "CARD_TOKEN_URL",
      "STATUS_URL"
    ],
    "statusCodes": [{
      "code": "Authorized",
      "desc": "Authorized"
    }, {
      "code": "Pending",
      "desc": "Pending"
    }, {
      "code": "Card Verified",
      "desc": "Card Verified"
    }, {
      "code": "Declined",
      "desc": "Declined"
    },
    {
      "code": "Voided",
      "desc": "Voided"
    }, {
      "code": "Partially Captured",
      "desc": "Partially Captured"
    },
    {
      "code": "Captured",
      "desc": "Success"
    },
    {
      "code": "Partially Refunded",
      "desc": "Partially Refunded"
    },
    {
      "code": "Refunded",
      "desc": "Refunded"
    }, {
      "code": "Canceled",
      "desc": "Canceled"
    },
    {
      "code": "Expired",
      "desc": "Expired"
    },
    {
      "code": "Paid",
      "desc": "Paid"
    }
    ]

  },
  "checkout.seamless": { // NOSONAR
    "title": "Checkout Seamless",
    "credentials": [ // NOSONAR
      "ACCESS_KEY_ID",
      "ACCESS_VALUE",
      "PUBLIC_API_KEY",
      "CHANNEL_ID",
      "TOKEN_URL",
      "ORDER_URL",
      "CARD_TOKEN_URL",
      "STATUS_URL"
    ],
    "statusCodes": [{
      "code": "Authorized",
      "desc": "Authorized"
    }, {
      "code": "Pending",
      "desc": "Pending"
    }, {
      "code": "Card Verified",
      "desc": "Card Verified"
    }, {
      "code": "Declined",
      "desc": "Declined"
    },
    {
      "code": "Voided",
      "desc": "Voided"
    }, {
      "code": "Partially Captured",
      "desc": "Partially Captured"
    },
    {
      "code": "Captured",
      "desc": "Success"
    },
    {
      "code": "Partially Refunded",
      "desc": "Partially Refunded"
    },
    {
      "code": "Refunded",
      "desc": "Refunded"
    }, {
      "code": "Canceled",
      "desc": "Canceled"
    },
    {
      "code": "Expired",
      "desc": "Expired"
    },
    {
      "code": "Paid",
      "desc": "Paid"
    }
    ]

  },
  "zaakpay.seamless": {
    "title": "ZaakPay Seamless",
    "credentials": [
      "IDENTIFIER",
      "API_KEY",
      "SECRET_KEY",
      "ENCRYPTION_KEY_ID",
      "ENCRYPTION_KEY",
      "ORDER_URL",
      "STATUS_URL"
    ],
    "statusCodes": [{
      "code": "103",
      "desc": "Fraud Detected"
    }, {
      "code": "110",
      "desc": "MerchantIdentifier field missing or blank"
    }, {
      "code": "111",
      "desc": "MerchantIdentifier not valid"
    }, {
      "code": "129",
      "desc": "OrderId field missing or blank"
    },
    {
      "code": "155",
      "desc": "Mode received with request was not valid"
    }, {
      "code": "180",
      "desc": "Checksum received with request is not equal to what we calculated"
    },
    {
      "code": "182",
      "desc": "Merchant Data not complete in our database"
    },
    {
      "code": "189",
      "desc": "Checksum was blank."
    },
    {
      "code": "190",
      "desc": "OrderId either not processed or Rejected."
    }, {
      "code": "191",
      "desc": "Merchant Identifier or Order Id was not valid"
    },
    {
      "code": "205",
      "desc": "We could not find this transaction in our database"
    },
    {
      "code": "206",
      "desc": "Transaction in Scheduled state."
    }, {
      "code": "207",
      "desc": "Transaction in Initiated state."
    }, {
      "code": "206",
      "desc": "Transaction in Scheduled state."
    }, {
      "code": "208",
      "desc": "Transaction in Processing state."
    }, {
      "code": "209",
      "desc": "Transaction has been authorized."
    }, {
      "code": "210",
      "desc": "Transaction has been put on hold."
    }, {
      "code": "211",
      "desc": "Transaction is incomplete."
    },
    {
      "code": "212",
      "desc": "Transaction has been settled."
    }, {
      "code": "213",
      "desc": "Transaction has been canceled."
    }, {
      "code": "223",
      "desc": "Data Validation success."
    }, {
      "code": "228",
      "desc": "Transaction has been captured."
    }, {
      "code": "400",
      "desc": "Your Bank has declined this transaction, please Retry this payment with another Card."
    }
    ]

  },
  "quickpay.seamless": {
    "title": "quickpay seamless",
    "credentials": [
      "MID",
      "KEY",
      "URL",
    ],
    "statusCodes": [
      {
        "code": "SUCCESS",
        "desc": "Success"
      },
      {
        "code": "CREATED",
        "desc": "PENDING"
      },
      {
        "code": "PENDING",
        "desc": "PENDING"
      },
      {
        "code": "FAIL",
        "desc": "FAILED"
      },
      {
        "code": "FAILED",
        "desc": "FAILED"
      },
      {
        "code": "INVALID",
        "desc": "FAILED"
      },
      {
        "code": "DUPLICATE",
        "desc": "FAILED"
      },
      {
        "code": "UNAUTHORIZED",
        "desc": "FAILED"
      },
    ]
  },
  "ccavenue.nonseamless": {
    "title": "Ccavenue NonSeamles",
    "credentials": [
      "WORKING_KEY",
      "ACCESS_CODE",
      "MERCHANT_ID",
      "URL",
      "STATUS_URL"
    ],
    "statusCodes": [{
      "code": "Success",
      "desc": "SUCCESS"
    },
    {
      "code": "Failure",
      "desc": "FAILURE"
    }, {
      "code": "Aborted",
      "desc": "Aborted"
    }, {
      "code": "Invalid",
      "desc": "Invalid"
    }
    ]
  },
  "ccavenue.seamless": {
    "title": "Ccavenue Seamless",
    "credentials": [
      "WORKING_KEY",
      "ACCESS_CODE",
      "MERCHANT_ID",
      "URL",
      "STATUS_URL"
    ],
    "statusCodes": [{
      "code": "Success",
      "desc": "SUCCESS"
    },
    {
      "code": "Failure",
      "desc": "FAILURE"
    }, {
      "code": "Aborted",
      "desc": "Aborted"
    }, {
      "code": "Invalid",
      "desc": "Invalid"
    }
    ]
  },
  "tap.seamless": {
    "title": "Tap Seamles",
    "credentials": [
      "SECRET_KEY",
      "PUBLIC_KEY",
      "URL",
      "STATUS_URL"
    ],
    "statusCodes": STATUS_CODES.TAP_EXTENSIVE
  }, "tap.nonseamless": {
    "title": "Tap NonSeamles",
    "credentials": [
      "SECRET_KEY",
      "PUBLIC_KEY",
      "URL",
      "STATUS_URL",
      "BENEFIT_ID"
    ],
    "statusCodes": STATUS_CODES.TAP_EXTENSIVE
  },
  "knetotto.nonseamless": {
    "title": "KNet OTTO Non Seamless",
    "credentials": [
      "GATEWAY_CODE",
      "USERNAME",
      "PASSWORD",
      "URL",
      "STATUS_URL"
    ],
    "statusCodes": [{
      "code": "CAPTURED",
      "desc": "Success"
    }, {
      "code": "Fail",
      "desc": "Fail"
    }]
  },

  "ngenius.nonseamless": {
    "title": "N-genius NonSeamles",
    "credentials": [
      "API_KEY",
      "OUTLET_REF",
      "TOKEN_URL",
      "TOKEN_HEADER",
      "CREATE_URL"
    ],
    statusCodes: [
      {
        "code": "PARTIAL_REFUNDED",
        "desc": "PARTIALLY_REFUNDED"
      },
      {
        "code": "REFUNDED",
        "desc": "REFUNDED"
      },
      {
        "code": "REFUNDED",
        "desc": "REVERSED"
      },
      {
        "code": "200",
        "desc": "PURCHASED"
      },
      {
        "code": "400",
        "desc": "FAILED"
      },
      {
        "code": "200",
        "desc": "CAPTURED"
      },
      {
        "code": "200",
        "desc": "Successful"
      },
      {
        "code": "REFUND_FAILED",
        "desc": "FAILURE"
      },
      {
        "code": "FAIL",
        "desc": "Fail"
      }
    ],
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
      "PAYLINK_EXPIRY",
      "AUTH_HEADER",
    ],
    "statusCodes": STATUS_CODES.JUSPAY_STANDARD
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
      "CARD_ENCODING_KEY",
      "AUTH_HEADER",

    ],
    "statusCodes": STATUS_CODES.JUSPAY_STANDARD
  },
  "worldline.nonseamless": {
    "title": "worldline Nonseamless",
    "credentials": [
      "Merchant Code",
      "Scheme Code",
      "Encryption Key",
      "Encryption IV",
      "Integration type",
      "Platform",
      "ClientScript",
      "SeverScript",
      "requestURL"
    ],
    "statusCodes": [
      {
        "code": "0300",
        "desc": "Success"
      },
      {
        "code": "0398",
        "desc": "Initiated"
      },
      {
        "code": "0399",
        "desc": "failure"
      },
      {
        "code": "0396",
        "desc": "Processed"
      },
      {
        "code": "0392",
        "desc": "Aborted"
      }
    ]
  },
  "worldline.seamless": {
    "title": "worldline Seamless",
    "credentials": [
      "Merchant Code",
      "Scheme Code",
      "Encryption Key",
      "Encryption IV",
      "Integration type",
      "Platform",
      "ClientScript",
      "SeverScript"
    ],
    "statusCodes": [
      {
        "code": "0300",
        "desc": "Success"
      },
      {
        "code": "0398",
        "desc": "Initiated"
      },
      {
        "code": "0399",
        "desc": "failure"
      },
      {
        "code": "0396",
        "desc": "Processed"
      },
      {
        "code": "0392",
        "desc": "Aborted"
      }
    ]
  },
  "tezjet.nonseamless": {
    "title": "tezjet Nonseamless",
    "credentials": [
      "API Version",
      "Merchant ID",
      "Merchant password",
      "Server URL",
      "sid",
      "lang"
    ],
    "statusCodes": [
      {
        "code": "approved",
        "desc": "Success"
      },
      {
        "code": "waitingauthcomplete",
        "desc": "waitingauthcomplete"
      },
      {
        "code": "canceled",
        "desc": "canceled"
      },
      {
        "code": "processing",
        "desc": "processing"
      }
    ]
  },
  "themap.nonseamless": {
    "title": "themap Nonseamless",
    "credentials": ["key", "Merchant name", "Merchant password", "Terminal password", "Server URL"],
    "statusCodes": STATUS_CODES.THEMAP_STANDARD
  },
  "themap.seamless": {
    "title": "TheMAP seamless",
    "credentials": ["key", "Merchant name", "Merchant password", "Terminal password", "Server URL"],
    "statusCodes": STATUS_CODES.THEMAP_STANDARD
  },
  "urbanledger.nonseamless": {
    "title": "urbanledger Nonseamless",
    "credentials": [
      "mid",
      "terminal id",
      "public-key",
      "urbanledgerURL",
      "request_type"
    ],
    "statusCodes": STATUS_CODES.URBANLEDGER_STANDARD
  },
  "demirbank.seamless": {
    "title": "demirbank seamless",
    "credentials": [
      "CLIENT_ID",
      "ADMIN_USER",
      "PASSWORD",
      "API_USER",
      "STOREKEY",
      "3D_URL",
      "API_URL",
      "RND",
      "INSTALMENT",
      "ISLEMTIPI",
      "LANG",
      "FORM_URL",
      "STORETYPE",
      "ENCODING",
      "CURRENCY",
    ],
    "statusCodes": [
      {
        "code": "Approved",
        "desc": "Approved"
      },
      {
        "code": "Declined",
        "desc": "Declined"
      },
      {
        "code": "Error",
        "desc": "Error"
      }
    ]
  },
  "tezjet.seamless": {
    "title": "tezjet seamless",
    "credentials": [
      "authenticate",

      "URL"
    ],
    "statusCodes": [
      {
        "code": 0,
        "desc": "Payer found in the system"
      },
      {
        "code": 114,
        "desc": "Payer not found in the system"
      },
      {
        "code": 110,
        "desc": "Transaction created successfully"
      },
      {
        "code": 111,
        "desc": "Invalid amount format"
      },
      {
        "code": 112,
        "desc": "A transaction with this quid already exists in the system"
      },
      {
        "code": 115,
        "desc": "The payer's account was not found in the system"
      },
      {
        "code": 117,
        "desc": "OTP has not been created"
      },
      {
        "code": 118,
        "desc": "Exceeded the maximum number of SMS generation attempts"
      },
      {
        "code": 220,
        "desc": "Transaction successfully confirmed"
      },
      {
        "code": 221,
        "desc": "Transaction successfully canceled"
      },
      {
        "code": 222,
        "desc": "Transaction with this quid has already been confirmed"
      },
      {
        "code": 223,
        "desc": "Confirmation timed out"
      },
      {
        "code": 225,
        "desc": "OTP is incorrect"
      },
      {
        "code": 226,
        "desc": "OTP not confirmed"
      },
      {
        "code": 227,
        "desc": "Error in the MV service"
      },
      {
        "code": 228,
        "desc": "Insufficient funds"
      },
      {
        "code": 301,
        "desc": "Transaction with this quid was not found in the MB system"
      },
      {
        "code": 330,
        "desc": "Transaction successful"
      },
      {
        "code": 331,
        "desc": "Transaction in progress"
      },
      {
        "code": 332,
        "desc": "Transaction failed"
      },
      {
        "code": 101,
        "desc": "Communication error with ISP/supplier"
      },
      {
        "code": -1,
        "desc": "An internal error has occurred"
      },
      {
        "code": 300,
        "desc": "Transaction with this quid was not found in the system"
      }
    ]
  },
  "netauthorize.seamless": {
    "title": "netauthorize seamless",
    "credentials": [
      "YOUR_API_LOGIN_ID",
      "YOUR_TRANSACTION_KEY",
      "API Endpoint"
    ],
    "statusCodes": [
      {
        "code": "I00001",
        "desc": "Successful"
      },
      {
        "code": "E00040",
        "desc": "Failed"
      },
      {
        "code": "Approved",
        "desc": "Approved"
      },
      {
        "code": "Declined",
        "desc": "Declined"
      },
      {
        "code": "Error",
        "desc": "Failed"
      },
      {
        "code": "Held for Review",
        "desc": "Pending"
      }
    ]
  },

  "netauthorize.nonseamless": {
    "title": "netauthorize Nonseamless",
    "credentials": [
      "YOUR_API_LOGIN_ID",
      "YOUR_TRANSACTION_KEY",
      "CLIENT_KEY",
      "API Endpoint",
      "API_URL",
      "FORM_JS_URL"
    ],
    "statusCodes": [
      {
        "code": "I00001",
        "desc": "Successful"
      },
      {
        "code": "E00040",
        "desc": "InValid"
      },
      {
        "code": "E00001",
        "desc": "Failed"
      },
      {
        "code": "E00078",
        "desc": "Failed"

      },
      {
        "code": "Approved",
        "desc": "Approved"
      },
      {
        "code": "Declined",
        "desc": "Declined"
      },
      {
        "code": "Error",
        "desc": "Failed"
      },
      {
        "code": "Held for Review",
        "desc": "Pending"
      }
    ]
  },
  "telr.nonseamless": {
    "title": "telr Nonseamless",
    "credentials": [
      "STORE_ID",
      "AUTH_KEY",
      "TEST",
      "DESCRIPTION",
      "URL"
    ],
    "statusCodes": [
      {
        "code": "PENDING",
        "desc": "PENDING"
      },
      {
        "code": "SUCCESS",
        "desc": "SUCCESS"
      },
      {
        "code": "FAILED",
        "desc": "FAILED"
      }
    ]
  },
  "payu.nonseamless": {
    "title": "PayU Nonseamless",
    "credentials": [
      "MID", "SALT", "PAYMENT_URL", "STATUS_URL"
    ],
    "statusCodes": STATUS_CODES.PAYU_STANDARD
  },
  "urbanledger.seamless": {
    "title": "urbanledger seamless",
    "credentials": [
      "mid",
      "terminal id",
      "public-key",
      "urbanledgerURL",
      "request_type"
    ],
    "statusCodes": STATUS_CODES.URBANLEDGER_STANDARD
  },
  "curacao.nonseamless": {
    "title": "curacao Nonseamless",
    "credentials": [
      "client_id", "client_secret", "url"
    ],
    "statusCodes": [{
      "code": "captured",
      "desc": "Success"
    },
    {
      "code": "success",
      "desc": "Success"
    },
    {
      "code": "error",
      "desc": "FAILED"
    },
    {
      "code": "dropped",
      "desc": "FAILED"
    },
    {
      "code": "authorized",
      "desc": "authorized"
    },
    {
      "code": "refunded",
      "desc": "refunded"
    },
    {
      "code": "pending",
      "desc": "PENDING"
    },
    {
      "code": "declined",
      "desc": "FAILED"
    },
    {
      "code": "new",
      "desc": "in progress"
    }

    ]
  },
  "epay.nonseamless": {
    "title": "EPAY Nonseamless",
    "credentials": [
      "BASE_URL",
      "API_URL",
      "MID",
      "USERID",
      "PASSWORD",
      "HASHSALT",
      "REV_HASHSALT",
      "ENC_DEC_KEY",
      "TID",
      "SOURCE",
      "API_VERSION"
    ],
    "statusCodes": [
      {
        "code": "TXN_SUCCESS",
        "desc": "Success"
      },
      {
        "code": "TXN_FAILED",
        "desc": "Failed"
      },
      {
        "code": "TXN_PENDING",
        "desc": "Pending"
      },
      {
        "code": "TXN_CANCELED",
        "desc": "Failed"
      }
    ]
  },
  "razorpay_subscription.nonseamless": {
    "title": "Razorpay Subscription",
    "credentials": [
      "PASSWORD",
      "MID",
      "STATUS_URL",
      "PAYMENT_URL",
      "CAPTURE_URL",
      "ORDER_URL",
      "RAZORPAY_AUTHENTICATION",
      "RAZORPAY_URL"
    ],
    "statusCodes": STATUS_CODES.RAZORPAY_STANDARD
  },
  "payer.nonseamless": {
    "title": "Payer Nonseamless",
    "credentials": [
      "PASSWORD",
      "MID",
      "STATUS_URL",
      "PAYMENT_URL",
      "CAPTURE_URL",
      "ORDER_URL",
      "RAZORPAY_AUTHENTICATION",
      "RAZORPAY_URL"
    ],
    "statusCodes": STATUS_CODES.RAZORPAY_STANDARD
  },

  "payer.seamless": {
    "title": "Payer Seamless",
    "credentials": [
      "PASSWORD",
      "MID",
      "STATUS_URL",
      "PAYMENT_URL",
      "CAPTURE_URL",
      "ORDER_URL",
      "RAZORPAY_AUTHENTICATION",
      "RAZORPAY_URL"
    ],
    "statusCodes": STATUS_CODES.RAZORPAY_STANDARD
  },

  "myo.nonseamless": {
    "title": "MYO Nonseamless",
    "credentials": [
      "API Version", "Merchant password", "Server URL", "sid", "lang"
    ],
    "statusCodes": [{
      "code": "captured",
      "desc": "Success"
    },
    {
      "code": "created",
      "desc": "Created"
    },
    {
      "code": "failed",
      "desc": "Failed"
    },
    {
      "code": "processed",
      "desc": "Processed"
    }
    ]
  },

  "mbank.seamless": {
    "title": "MBank seamless",
    "credentials": [
      "authenticate", "URL"
    ],
    "statusCodes": [{
      "code": "captured",
      "desc": "Success"
    },
    {
      "code": "created",
      "desc": "Created"
    },
    {
      "code": "failed",
      "desc": "Failed"
    },
    {
      "code": "processed",
      "desc": "Processed"
    }
    ]
  },
  "ngenius.seamless": {
    title: "N-genius Seamless",
    credentials: ["API_KEY", "OUTLET_REF", "TOKEN_URL", "TOKEN_HEADER", "CREATE_URL"],
    statusCodes: [
      {
        "code": "PARTIAL_REFUNDED",
        "desc": "PARTIALLY_REFUNDED"
      },
      {
        "code": "REFUNDED",
        "desc": "REFUNDED"
      },
      {
        "code": "REFUNDED",
        "desc": "REVERSED"
      },
      {
        "code": "200",
        "desc": "PURCHASED"
      },
      {
        "code": "400",
        "desc": "FAILED"
      },
      {
        "code": "200",
        "desc": "CAPTURED"
      },
      {
        "code": "200",
        "desc": "Successful"
      },
      {
        "code": "REFUND_FAILED",
        "desc": "FAILURE"
      }
    ],
  },
  "ngeniusstandard.seamless": {
    title: "N-genius Seamless Standard",
    credentials: ["API_KEY", "OUTLET_REF", "TOKEN_URL", "TOKEN_HEADER", "CREATE_URL"],
    statusCodes: [
      {
        "code": "PARTIAL_REFUNDED",
        "desc": "PARTIALLY_REFUNDED"
      },
      {
        "code": "REFUNDED",
        "desc": "REFUNDED"
      },
      {
        "code": "REFUNDED",
        "desc": "REVERSED"
      },
      {
        "code": "200",
        "desc": "PURCHASED"
      },
      {
        "code": "400",
        "desc": "FAILED"
      },
      {
        "code": "200",
        "desc": "CAPTURED"
      },
      {
        "code": "200",
        "desc": "Successful"
      },
      {
        "code": "REFUND_FAILED",
        "desc": "FAILURE"
      }
    ],
  },
  "paytabs.nonseamless": {
    "title": "PayTabs Nonseamless",
    "credentials": [
      "SERVER_KEY",
      "DOMAIN",
      "PROFILE_ID",
      "CURRENCY"
    ],
    "statusCodes": [
      {
        "code": "AUTHORIZED",
        "desc": "Payment Captured Successfully"
      },
      {
        "code": "AUTHORIZED",
        "desc": "Payment Authorized"
      },
      {
        "code": "PENDING",
        "desc": "Payment Pending"
      },
      {
        "code": "FAILED",
        "desc": "Payment Failed"
      },
      {
        "code": "CANCELLED",
        "desc": "Payment Cancelled"
      },
      {
        "code": "REFUNDED",
        "desc": "Payment Refunded"
      },
      {
        "code": "PARTIAL_REFUNDED",
        "desc": "Payment Partially Refunded"
      },
      {
        "code": "REFUND_PENDING",
        "desc": "Refund Pending"
      },
      {
        "code": "REFUND_FAILED",
        "desc": "Refund Failed"
      }

    ]
  },
  "paytabs.seamless": {
    "title": "PayTabs Seamless",
    "credentials": [
      "SERVER_KEY",
      "DOMAIN",
      "PROFILE_ID",
      "CURRENCY"
    ],
    "statusCodes": [
      {
        "code": "AUTHORIZED",
        "desc": "Payment Captured Successfully"
      },
      {
        "code": "AUTHORIZED",
        "desc": "Payment Authorized"
      },
      {
        "code": "PENDING",
        "desc": "Payment Pending"
      },
      {
        "code": "FAILED",
        "desc": "Payment Failed"
      },
      {
        "code": "CANCELLED",
        "desc": "Payment Cancelled"
      },
      {
        "code": "REFUNDED",
        "desc": "Payment Refunded"
      },
      {
        "code": "PARTIAL_REFUNDED",
        "desc": "Payment Partially Refunded"
      },
      {
        "code": "REFUND_PENDING",
        "desc": "Refund Pending"
      },
      {
        "code": "REFUND_FAILED",
        "desc": "Refund Failed"
      }

    ]
  },

  "hyperpay.nonseamless": {
    "title": "HyperPay Nonseamless",
    "credentials": [
      "HYPERPAY_ACCESS_TOKEN",
      "HYPERPAY_ENTITY_APPLEPAY",
      "HYPERPAY_ENTITY_MADA",
      "HYPERPAY_ENTITY_PA",
      "HYPERPAY_ENTITY_VISA_MC",
      "HYPERPAY_URL",
      "BRANDS",
      "entityId",
      "testMode",
      "PAYMENT_TYPE",
      "INTEGRITY",
      "WEBHOOK_DEC_KEY",
      "WEBHOOK_SECRET"
    ],
    "statusCodes": [
      {
        "code": "000.000.000",
        "desc": "Transaction succeeded"
      },
      {
        "code": "000.000.100",
        "desc": "successful request"
      },
      {
        "code": "000.100.110",
        "desc": "Request successfully processed in Merchant in Integrator Test Mode"
      },
      {
        "code": "000.100.111",
        "desc": "Request successfully processed in Merchant in Validator Test Mode"
      },
      {
        "code": "000.100.112",
        "desc": "Request successfully processed in Merchant in Connector Test Mode"
      },
      {
        "code": "000.200.000",
        "desc": "transaction pending"
      },
      {
        "code": "000.200.100",
        "desc": "successfully created checkout"
      },
      {
        "code": "000.300.000",
        "desc": "Two-step transaction succeeded"
      },
      {
        "code": "000.400.000",
        "desc": "Transaction succeeded (please review manually due to fraud suspicion)"
      },
      {
        "code": "000.400.100",
        "desc": "Transaction succeeded (please review manually, risk after payment)"
      },
      {
        "code": "000.600.000",
        "desc": "Transaction succeeded due to external update"
      },
      {
        "code": "800.100.151",
        "desc": "Transaction declined (invalid card)"
      },
      {
        "code": "800.100.153",
        "desc": "Transaction declined (invalid CVV)"
      },
      {
        "code": "100.100.101",
        "desc": "Invalid credit card, bank account number or bank name"
      },
      {
        "code": "200.300.404",
        "desc": "Invalid or missing parameter"
      },
      {
        "code": "100.380.401",
        "desc": "User Authentication Failed (3DS)"
      },
      {
        "code": "100.390.103",
        "desc": "PARes Validation Failed (3DS)"
      },
      {
        "code": "100.396.101",
        "desc": "Cancelled by user"
      },
      {
        "code": "999.999.999",
        "desc": "UNDEFINED CONNECTOR/ACQUIRER ERROR"
      }

    ]
  },
  "hyperpay.seamless": {
    "title": "HyperPay Seamless",
    "credentials": [
      "HYPERPAY_ACCESS_TOKEN",
      "HYPERPAY_ENTITY_APPLEPAY",
      "HYPERPAY_ENTITY_MADA",
      "HYPERPAY_ENTITY_PA",
      "HYPERPAY_ENTITY_VISA_MC",
      "HYPERPAY_URL",
      "BRANDS",
      "entityId",
      "testMode",
      "PAYMENT_TYPE",
      "INTEGRITY",
      "WEBHOOK_DEC_KEY",
      "WEBHOOK_SECRET",
      "showApplePay",
      "showSamsungPay",
      "showGooglePay"
    ],
    "statusCodes": [
      {
        "code": "000.000.000",
        "desc": "Transaction succeeded"
      },
      {
        "code": "000.000.100",
        "desc": "successful request"
      },
      {
        "code": "000.100.110",
        "desc": "Request successfully processed in Merchant in Integrator Test Mode"
      },
      {
        "code": "000.100.111",
        "desc": "Request successfully processed in Merchant in Validator Test Mode"
      },
      {
        "code": "000.100.112",
        "desc": "Request successfully processed in Merchant in Connector Test Mode"
      },
      {
        "code": "000.200.000",
        "desc": "transaction pending"
      },
      {
        "code": "000.200.100",
        "desc": "successfully created checkout"
      },
      {
        "code": "000.300.000",
        "desc": "Two-step transaction succeeded"
      },
      {
        "code": "000.400.000",
        "desc": "Transaction succeeded (please review manually due to fraud suspicion)"
      },
      {
        "code": "000.400.100",
        "desc": "Transaction succeeded (please review manually, risk after payment)"
      },
      {
        "code": "000.600.000",
        "desc": "Transaction succeeded due to external update"
      },
      {
        "code": "800.100.151",
        "desc": "Transaction declined (invalid card)"
      },
      {
        "code": "800.100.153",
        "desc": "Transaction declined (invalid CVV)"
      },
      {
        "code": "100.100.101",
        "desc": "Invalid credit card, bank account number or bank name"
      },
      {
        "code": "200.300.404",
        "desc": "Invalid or missing parameter"
      },
      {
        "code": "100.380.401",
        "desc": "User Authentication Failed (3DS)"
      },
      {
        "code": "100.390.103",
        "desc": "PARes Validation Failed (3DS)"
      },
      {
        "code": "100.396.101",
        "desc": "Cancelled by user"
      },
      {
        "code": "999.999.999",
        "desc": "UNDEFINED CONNECTOR/ACQUIRER ERROR"
      }

    ]
  },
  "foree.nonseamless": {
    "title": "Foree Nonseamless",
    "credentials": [
      "API_KEY",
      "BASE_URL",
      "BILLER_NAME",
    ],
    "statusCodes": [
      {
        "code": "0",
        "desc": "Success"
      },
      {
        "code": "paid",
        "desc": "Payment Paid"
      },
      {
        "code": "settled",
        "desc": "Payment Settled"
      },
      {
        "code": "400",
        "desc": "Invalid and Missing Error"
      },
      {
        "code": "5001",
        "desc": "Invalid format of amount"
      },
      {
        "code": "8201",
        "desc": "General Error"
      },
      {
        "code": "9000",
        "desc": "General Error"
      }
    ]
  },
    "payglocal.nonseamless": {
    "title": "PayGlocal Nonseamless",
    "credentials": [
      "API_KEY",
      "BASE_URL",
      "MERCHANT_ID",
      "MERCHANT_PRIVATE_KEY",
      "MERCHANT_PRIVATE_KEY_ID",
      "PAYGLOCAL_PUBLIC_CERT",
      "PAYGLOCAL_PUBLIC_CERT_KEY_ID",
    ],
    "statusCodes": [
      {
        "code": "SENT_FOR_CAPTURE",
        "desc": "Payment sent for capture - ship the goods"
      },
      {
        "code":"REFUND_STARTED",
        "desc":"Payment refund is in progress"
      },
      {
        "code": "SENT_FOR_REFUND",
        "desc": "Payment sent for refund successfully"
      },
      {
        "code": "INPROGRESS",
        "desc": "Transaction is in progress"
      },
      {
        "code": "ABANDONED",
        "desc": "Payment flow abandoned by the consumer"
      },
      {
        "code": "CUSTOMER_CANCELLED",
        "desc": "Payment cancelled by the customer"
      },
      {
        "code": "ISSUER_DECLINE",
        "desc": "Payment declined by the card issuer"
      },
      {
        "code": "AUTHENTICATION_TIMEOUT",
        "desc": "Payment timed out on authentication page"
      },
      {
        "code": "GENERAL_DECLINE",
        "desc": "Payment declined by PayGlocal due to risk reasons"
      },
      {
        "code": "REQUEST_ERROR",
        "desc": "Request has a field level issue"
      },
      {
        "code": "SYSTEM_ERROR",
        "desc": "PayGlocal system error - retry later"
      }
    ]
  },
  "payglocal.seamless": {
    "title": "PayGlocal Seamless",
    "credentials": [
       "API_KEY",
      "BASE_URL",
      "MERCHANT_ID",
      "MERCHANT_PRIVATE_KEY",
      "MERCHANT_PRIVATE_KEY_ID",
      "PAYGLOCAL_PUBLIC_CERT",
      "PAYGLOCAL_PUBLIC_CERT_KEY_ID",
    ],
    "statusCodes": [
      {
        "code": "SENT_FOR_CAPTURE",
        "desc": "Payment sent for capture - ship the goods"
      },
      {
        "code":"REFUND_STARTED",
        "desc":"Payment refund is in progress"
      },
      {
        "code": "SENT_FOR_REFUND",
        "desc": "Payment sent for refund successfully"
      },
      {
        "code": "INPROGRESS",
        "desc": "Transaction is in progress"
      },
      {
        "code": "ABANDONED",
        "desc": "Payment flow abandoned by the consumer"
      },
      {
        "code": "CUSTOMER_CANCELLED",
        "desc": "Payment cancelled by the customer"
      },
      {
        "code": "ISSUER_DECLINE",
        "desc": "Payment declined by the card issuer"
      },
      {
        "code": "AUTHENTICATION_TIMEOUT",
        "desc": "Payment timed out on authentication page"
      },
      {
        "code": "GENERAL_DECLINE",
        "desc": "Payment declined by PayGlocal due to risk reasons"
      },
      {
        "code": "REQUEST_ERROR",
        "desc": "Request has a field level issue"
      },
      {
        "code": "SYSTEM_ERROR",
        "desc": "PayGlocal system error - retry later"
      }
    ]
  },

  // ---------------------------------------------------------------------------
  // Acquirers synced from payflow_new_hostpage (branch feature/acquirer-failure-reason).
  // credentials[] = merchant-config fields each host-page client reads (via
  // credential.X, credential['x'], destructuring, or getCredentialValue()).
  // statusCodes[] = raw acquirer status/result/error codes each client recognises,
  // mapped to their normalized meaning. Clients marked UNVERIFIED in host_page and
  // pure CRUD/orchestrator clients use the standard SUCCESS/PENDING/FAILED/REJECTED
  // set. VERIFY credentials + status mapping against each live merchant config
  // before go-live. Pre-existing keys (e.g. payglocal.seamless, tap.nonseamless)
  // are intentionally NOT duplicated here.
  // ---------------------------------------------------------------------------
  "2c2p.nonseamless": {
    "title": "2C2P Non-Seamless",
    "credentials": [
      "BASE_URL",
      "MERCHANT_ID",
      "SECRET_KEY"
    ],
    "statusCodes": [
      { "code": "A", "desc": "Success (Authorized)" },
      { "code": "S", "desc": "Success (Settled)" },
      { "code": "V", "desc": "Cancelled (Voided by customer)" },
      { "code": "F", "desc": "Failed" },
      { "code": "RJ", "desc": "Failed (Rejected)" },
      { "code": "0000", "desc": "Success" },
      { "code": "0001", "desc": "Pending (Transaction is pending)" },
      { "code": "2001", "desc": "Failed (Declined by issuer)" },
      { "code": "4001", "desc": "Failed (Authentication failed)" },
      { "code": "4002", "desc": "Failed (3DS card authentication failed)" }
    ]
  },
  "2c2p.seamless": {
    "title": "2C2P Seamless",
    "credentials": [
      "BASE_URL",
      "SECRET_KEY",
      "MERCHANT_ID",
      "PUBLIC_KEY_PEM"
    ],
    "statusCodes": [
      { "code": "A", "desc": "Success (Authorized)" },
      { "code": "S", "desc": "Success (Settled)" },
      { "code": "V", "desc": "Cancelled (Voided by customer)" },
      { "code": "F", "desc": "Failed" },
      { "code": "RJ", "desc": "Failed (Rejected)" },
      { "code": "0000", "desc": "Success" },
      { "code": "0001", "desc": "Pending (Transaction is pending)" },
      { "code": "2001", "desc": "Failed (Declined by issuer)" },
      { "code": "4001", "desc": "Failed (Authentication failed)" },
      { "code": "4002", "desc": "Failed (3DS card authentication failed)" }
    ]
  },
  "adyen.nonseamless": {
    "title": "Adyen Non-Seamless",
    "credentials": [
      "MERCHANT_ACCOUNT",
      "ORDER_URL",
      "REFUND_BASE_URL",
      "API_KEY"
    ],
    "statusCodes": [
      { "code": "active", "desc": "Pending (payment link active)" },
      { "code": "completed", "desc": "Success" },
      { "code": "paid", "desc": "Success" },
      { "code": "expired", "desc": "Failed (payment link expired before payment)" },
      { "code": "AUTHORISATION", "desc": "Success (webhook auth event)" },
      { "code": "received", "desc": "Refunded (refund received)" },
      { "code": "11", "desc": "Failed (3DS/authentication refusal reason)" }
    ]
  },
  "adyen.seamless": {
    "title": "Adyen Seamless",
    "credentials": [
      "MERCHANT_ACCOUNT",
      "STATUS_URL",
      "REFUND_BASE_URL",
      "ORDER_URL",
      "API_KEY"
    ],
    "statusCodes": [
      { "code": "Authorised", "desc": "Success" },
      { "code": "Received", "desc": "Pending (in flight)" },
      { "code": "Pending", "desc": "Pending" },
      { "code": "PresentToShopper", "desc": "Pending (present to shopper)" },
      { "code": "Refused", "desc": "Failed (declined)" },
      { "code": "Error", "desc": "Failed (technical error)" },
      { "code": "Cancelled", "desc": "Cancelled" },
      { "code": "AUTHORISATION", "desc": "Success (webhook auth event)" },
      { "code": "received", "desc": "Refunded (refund received)" },
      { "code": "11", "desc": "Failed (3DS/authentication refusal reason)" }
    ]
  },
  "afs.nonseamless": {
    "title": "AFS Non-Seamless",
    "credentials": [
      "MERCHANT_ID",
      "TERMINAL_ID",
      "STATUS_URL",
      "ORDER_URL",
      "REFUND_URL",
      "API_KEY",
      "PASSWORD"
    ],
    "statusCodes": [
      { "code": "00", "desc": "Success (Approved)" },
      { "code": "000", "desc": "Success (Approved)" },
      { "code": "05", "desc": "Failed (Do not honour)" },
      { "code": "51", "desc": "Failed (Insufficient funds)" },
      { "code": "T0", "desc": "Failed (3DS authentication failed)" },
      { "code": "T2", "desc": "Failed (3DS authentication failed)" },
      { "code": "CANCELLED", "desc": "Cancelled (by customer)" },
      { "code": "TIMEOUT", "desc": "Failed (timed out)" },
      { "code": "EXPIRED", "desc": "Failed (expired)" },
      { "code": "ABORTED", "desc": "Cancelled (aborted)" }
    ]
  },
  "afs.seamless": {
    "title": "AFS Seamless",
    "credentials": [
      "MERCHANT_ID",
      "TERMINAL_ID",
      "STATUS_URL",
      "ORDER_URL",
      "REFUND_URL",
      "API_KEY",
      "PASSWORD"
    ],
    "statusCodes": [
      { "code": "00", "desc": "Success (Approved)" },
      { "code": "000", "desc": "Success (Approved)" },
      { "code": "05", "desc": "Failed (Do not honour)" },
      { "code": "51", "desc": "Failed (Insufficient funds)" },
      { "code": "54", "desc": "Failed (Expired card)" },
      { "code": "82", "desc": "Failed (CVV error)" },
      { "code": "T0", "desc": "Failed (3DS authentication failed)" },
      { "code": "T2", "desc": "Failed (3DS authentication failed)" },
      { "code": "CANCELLED", "desc": "Cancelled (by customer)" },
      { "code": "TIMEOUT", "desc": "Failed (timed out)" },
      { "code": "EXPIRED", "desc": "Failed (expired)" },
      { "code": "ABORTED", "desc": "Cancelled (aborted)" }
    ]
  },
  "airtelmoney.nonseamless": {
    "title": "Airtel Money Non-Seamless",
    "credentials": [
      "BASE_URL",
      "CLIENT_ID",
      "CLIENT_SECRET",
      "COUNTRY",
      "CURRENCY",
      "CALLBACK_HASH_KEY"
    ],
    "statusCodes": [
      { "code": "TS", "desc": "Success" },
      { "code": "TF", "desc": "Failed" },
      { "code": "TIP", "desc": "Pending (transaction in progress)" },
      { "code": "TA", "desc": "Pending (ambiguous)" }
    ]
  },
  "airwallex.nonseamless": {
    "title": "Airwallex Non-Seamless",
    "credentials": [
      "BASE_URL",
      "CLIENT_ID",
      "API_KEY",
      "HOSTED_URL",
      "WEBHOOK_SECRET"
    ],
    "statusCodes": [
      { "code": "SUCCEEDED", "desc": "Success" },
      { "code": "CAPTURE_REQUESTED", "desc": "Success (capture requested)" },
      { "code": "CANCELLED", "desc": "Cancelled" },
      { "code": "FAILED", "desc": "Failed" },
      { "code": "EXPIRED", "desc": "Failed (expired)" }
    ]
  },
  "airwallex.seamless": {
    "title": "Airwallex Seamless",
    "credentials": [
      "BASE_URL",
      "CLIENT_ID",
      "API_KEY",
      "WEBHOOK_SECRET"
    ],
    "statusCodes": [
      { "code": "SUCCEEDED", "desc": "Success" },
      { "code": "REQUIRES_CAPTURE", "desc": "Success (requires capture)" },
      { "code": "REQUIRES_CUSTOMER_ACTION", "desc": "Pending (requires customer action / 3DS)" },
      { "code": "REQUIRES_PAYMENT_METHOD", "desc": "Failed (requires payment method)" },
      { "code": "CANCELLED", "desc": "Cancelled" },
      { "code": "FAILED", "desc": "Failed" },
      { "code": "EXPIRED", "desc": "Failed (expired)" }
    ]
  },
  "alepay.nonseamless": {
    "title": "Alepay Non-Seamless",
    "credentials": [
      "BASE_URL",
      "TOKEN_KEY",
      "CHECKSUM_KEY"
    ],
    "statusCodes": [
      { "code": "000", "desc": "Success" },
      { "code": "SUCCESS", "desc": "Success" },
      { "code": "COMPLETED", "desc": "Success" },
      { "code": "PENDING", "desc": "Pending" },
      { "code": "PROCESSING", "desc": "Pending (processing)" },
      { "code": "WAITING", "desc": "Pending (waiting)" },
      { "code": "CANCEL", "desc": "Cancelled (by customer)" },
      { "code": "CANCELED", "desc": "Cancelled (by customer)" },
      { "code": "CANCELLED", "desc": "Cancelled (by customer)" },
      { "code": "USER_CANCEL", "desc": "Cancelled (by customer)" }
    ]
  },
  "authorizenet.nonseamless": {
    "title": "Authorize.Net Non-Seamless",
    "credentials": [
      "BASE_URL",
      "HOSTED_URL",
      "API_LOGIN_ID",
      "TRANSACTION_KEY",
      "SIGNATURE_KEY"
    ],
    "statusCodes": [
      { "code": "authorizedPendingCapture", "desc": "Success (authorised, pending capture)" },
      { "code": "capturedPendingSettlement", "desc": "Success (captured, pending settlement)" },
      { "code": "settledSuccessfully", "desc": "Success (settled)" },
      { "code": "declined", "desc": "Failed (declined by issuer)" },
      { "code": "generalError", "desc": "Failed (general processing error)" },
      { "code": "FDSPendingReview", "desc": "Pending (held for fraud review)" },
      { "code": "voided", "desc": "Cancelled (voided by customer)" },
      { "code": "1", "desc": "Success (Approved - responseCode)" },
      { "code": "2", "desc": "Failed (Declined - responseCode)" },
      { "code": "3", "desc": "Failed (Error - responseCode)" },
      { "code": "4", "desc": "Pending (Held for review - responseCode)" }
    ]
  },
  "authorizenet.seamless": {
    "title": "Authorize.Net Seamless",
    "credentials": [
      "BASE_URL",
      "API_LOGIN_ID",
      "TRANSACTION_KEY",
      "SIGNATURE_KEY"
    ],
    "statusCodes": [
      { "code": "1", "desc": "Success" },
      { "code": "2", "desc": "Failed" },
      { "code": "3", "desc": "Failed" },
      { "code": "4", "desc": "Held for review" },
      { "code": "authorizedPendingCapture", "desc": "Success" },
      { "code": "capturedPendingSettlement", "desc": "Success" },
      { "code": "settledSuccessfully", "desc": "Success" },
      { "code": "voided", "desc": "Cancelled" },
      { "code": "declined", "desc": "Failed" },
      { "code": "generalError", "desc": "Failed" },
      { "code": "FDSPendingReview", "desc": "Held for fraud review" },
      { "code": "refundPendingSettlement", "desc": "Refunded" }
    ]
  },
  "baokim.nonseamless": {
    "title": "Bao Kim Non-Seamless",
    "credentials": [
      "BASE_URL",
      "BPM_ID",
      "API_KEY",
      "SECRET_KEY",
      "MERCHANT_ID"
    ],
    "statusCodes": [
      { "code": "0", "desc": "Success" },
      { "code": "c", "desc": "Success" },
      { "code": "completed", "desc": "Success" },
      { "code": "paid", "desc": "Success" },
      { "code": "success", "desc": "Success" },
      { "code": "d", "desc": "Cancelled" },
      { "code": "canceled", "desc": "Cancelled" },
      { "code": "cancelled", "desc": "Cancelled" },
      { "code": "user_cancel", "desc": "Cancelled" },
      { "code": "f", "desc": "Failed" },
      { "code": "failed", "desc": "Failed" },
      { "code": "fail", "desc": "Failed" },
      { "code": "expired", "desc": "Failed" },
      { "code": "e", "desc": "Failed" }
    ]
  },
  "billdesk.nonseamless": {
    "title": "BillDesk Non-Seamless",
    "credentials": [
      "URL",
      "MERCHANT_ID",
      "SECURITY_ID",
      "CHECKSUM_KEY"
    ],
    "statusCodes": [
      { "code": "0300", "desc": "Success" },
      { "code": "0399", "desc": "Failed" },
      { "code": "NA", "desc": "Transaction could not be initiated at the bank" },
      { "code": "0002", "desc": "Pending" }
    ]
  },
  "cashfree.nonseamless": {
    "title": "Cashfree Non-Seamless",
    "credentials": [
      "URL",
      "APP_ID",
      "SECRET_KEY",
      "SANDBOX"
    ],
    "statusCodes": [
      { "code": "SUCCESS", "desc": "Success" },
      { "code": "PENDING", "desc": "Pending" },
      { "code": "NOT_ATTEMPTED", "desc": "Pending" },
      { "code": "FAILED", "desc": "Failed" },
      { "code": "USER_DROPPED", "desc": "Cancelled" },
      { "code": "CANCELLED", "desc": "Cancelled" },
      { "code": "VOID", "desc": "Failed" },
      { "code": "EXPIRED", "desc": "Failed" }
    ]
  },
  "cellpoint.nonseamless": {
    "title": "CellPoint Non-Seamless",
    "credentials": [
      "CLIENT_ID",
      "CLIENT_SECRET",
      "API_KEY",
      "BASE_URL",
      "MERCHANT_ID",
      "WEBHOOK_SECRET"
    ],
    "statusCodes": [
      { "code": "success", "desc": "Success" },
      { "code": "succeeded", "desc": "Success" },
      { "code": "captured", "desc": "Success" },
      { "code": "completed", "desc": "Success" },
      { "code": "paid", "desc": "Success" },
      { "code": "authorized", "desc": "Success" },
      { "code": "failed", "desc": "Failed" },
      { "code": "declined", "desc": "Failed" },
      { "code": "error", "desc": "Failed" },
      { "code": "cancelled", "desc": "Cancelled" },
      { "code": "canceled", "desc": "Cancelled" },
      { "code": "expired", "desc": "Failed" },
      { "code": "rejected", "desc": "Failed" }
    ]
  },
  "cellulant.nonseamless": {
    "title": "Cellulant Non-Seamless",
    "credentials": [
      "BASE_URL",
      "CLIENT_ID",
      "CLIENT_SECRET",
      "COUNTRY_CODE",
      "SERVICE_CODE"
    ],
    "statusCodes": [
      { "code": "178", "desc": "Success" },
      { "code": "176", "desc": "Partially Paid" },
      { "code": "129", "desc": "Failed" },
      { "code": "180", "desc": "Failed" },
      { "code": "success", "desc": "Success" },
      { "code": "paid", "desc": "Success" }
    ]
  },
  "checkout.nonseamless": {
    "title": "Checkout Non-Seamless",
    "credentials": [
      "CHANNEL_ID",
      "STATUS_URL",
      "ORDER_URL",
      "ACCESS_KEY_ID",
      "ACCESS_VALUE",
      "TOKEN_URL",
      "HOSTED_URL"
    ],
    "statusCodes": [
      { "code": "Authorized", "desc": "Success" },
      { "code": "Captured", "desc": "Success" },
      { "code": "Pending", "desc": "Pending" },
      { "code": "Refunded", "desc": "Refunded" },
      { "code": "Declined", "desc": "Failed" },
      { "code": "Expired", "desc": "Cancelled" },
      { "code": "Failed", "desc": "Failed" },
      { "code": "payment_declined", "desc": "Failed" },
      { "code": "payment_expired", "desc": "Cancelled" },
      { "code": "payment_canceled", "desc": "Cancelled" }
    ]
  },
"cybersource.nonseamless": {
    "title": "Cybersource Non-Seamless",
    "credentials": [
      "URL",
      "PROFILE_ID",
      "ACCESS_KEY",
      "SECRET_KEY",
      "REST_MERCHANT_ID",
      "REST_API_KEY_ID",
      "REST_SECRET_KEY",
      "REST_HOST",
      "WEBHOOK_KEY_ID",
      "WEBHOOK_SECRET_KEY",
      "WEBHOOK_MLE_PRIVATE_KEY"
    ],
    "statusCodes": [
      { "code": "ACCEPT", "desc": "Success" },
      { "code": "DECLINE", "desc": "Failed" },
      { "code": "ERROR", "desc": "Failed" },
      { "code": "CANCEL", "desc": "Cancelled" },
      { "code": "100", "desc": "Successful transaction" },
      { "code": "102", "desc": "One or more fields contain invalid data" },
      { "code": "202", "desc": "Expired card" },
      { "code": "203", "desc": "General decline of the card" },
      { "code": "204", "desc": "Insufficient funds" },
      { "code": "231", "desc": "Invalid account number" }
    ]
  },
"cybersource.seamless": {
    "title": "Cybersource Seamless",
    "credentials": [
      "BASE_URL",
      "HOST",
      "MERCHANT_ID",
      "API_KEY_ID",
      "SECRET_KEY",
      "WEBHOOK_KEY_ID",
      "WEBHOOK_SECRET_KEY",
      "WEBHOOK_MLE_PRIVATE_KEY",
      "TMS_MLE_PRIVATE_KEY",
      "ACQ_PASSKEY_VTS_SDK_URL",
      "ACQ_PASSKEY_VTS_API_KEY",
      "ACQ_PASSKEY_VTS_APP_ID",
      "ACQ_PASSKEY_AUTH_PROVIDER",
      "ACQ_PASSKEY_MERCHANT_NAME",
      "ACQ_PASSKEY_MERCHANT_URL"
    ],
    "statusCodes": [
      { "code": "AUTHORIZED", "desc": "Success" },
      { "code": "PARTIAL_AUTHORIZED", "desc": "Success" },
      { "code": "PENDING", "desc": "Pending" },
      { "code": "TRANSMITTED", "desc": "Success" },
      { "code": "SETTLED", "desc": "Success" },
      { "code": "PENDING_AUTHENTICATION", "desc": "Pending" },
      { "code": "AUTHENTICATION_REQUIRED", "desc": "Pending" },
      { "code": "INVALID_REQUEST", "desc": "Failed" },
      { "code": "DECLINED", "desc": "Failed" },
      { "code": "AUTHORIZED_RISK_DECLINED", "desc": "Failed" },
      { "code": "100", "desc": "Successful transaction" },
      { "code": "102", "desc": "One or more fields contain invalid data" },
      { "code": "202", "desc": "Expired card" },
      { "code": "203", "desc": "General decline of the card" },
      { "code": "204", "desc": "Insufficient funds" },
      { "code": "231", "desc": "Invalid account number" }
    ]
  },


  "dlocal.nonseamless": {
    "title": "dLocal Non-Seamless",
    "credentials": [
      "BASE_URL",
      "COUNTRY",
      "X_LOGIN",
      "SECRET_KEY",
      "X_TRANS_KEY"
    ],
    "statusCodes": [
      { "code": "PAID", "desc": "Success" },
      { "code": "AUTHORIZED", "desc": "Success" },
      { "code": "PENDING", "desc": "Pending" },
      { "code": "REJECTED", "desc": "Failed" },
      { "code": "CANCELLED", "desc": "Cancelled" },
      { "code": "EXPIRED", "desc": "Cancelled" }
    ]
  },
  "dlocal.seamless": {
    "title": "dLocal Seamless",
    "credentials": [
      "COUNTRY",
      "BASE_URL",
      "X_LOGIN",
      "SECRET_KEY",
      "X_TRANS_KEY"
    ],
    "statusCodes": [
      { "code": "PAID", "desc": "Success" },
      { "code": "AUTHORIZED", "desc": "Success" },
      { "code": "PENDING", "desc": "Pending" },
      { "code": "REJECTED", "desc": "Failed" },
      { "code": "CANCELLED", "desc": "Cancelled" },
      { "code": "EXPIRED", "desc": "Cancelled" }
    ]
  },
  "dpo.nonseamless": {
    "title": "DPO Non-Seamless",
    "credentials": [
      "BASE_URL",
      "COMPANY_TOKEN",
      "SERVICE_TYPE"
    ],
    "statusCodes": [
      { "code": "000", "desc": "Success" },
      { "code": "900", "desc": "Pending" },
      { "code": "901", "desc": "Failed" },
      { "code": "904", "desc": "Cancelled" }
    ]
  },
  "dpo.seamless": {
    "title": "DPO Seamless",
    "credentials": [
      "BASE_URL",
      "COMPANY_TOKEN",
      "SERVICE_TYPE"
    ],
    "statusCodes": [
      { "code": "000", "desc": "Success" },
      { "code": "900", "desc": "Pending" },
      { "code": "901", "desc": "Failed" },
      { "code": "904", "desc": "Cancelled" }
    ]
  },
  "easebuzz.nonseamless": {
    "title": "Easebuzz Non-Seamless",
    "credentials": [
      "BASE_URL",
      "KEY",
      "SALT"
    ],
    "statusCodes": [
      { "code": "success", "desc": "Success" },
      { "code": "failure", "desc": "Failed" },
      { "code": "userCancelled", "desc": "Cancelled" }
    ]
  },
  "easebuzz.seamless": {
    "title": "Easebuzz Seamless",
    "credentials": [
      "BASE_URL",
      "KEY",
      "SALT"
    ],
    "statusCodes": [
      { "code": "success", "desc": "Success" },
      { "code": "failure", "desc": "Failed" },
      { "code": "userCancelled", "desc": "Cancelled" }
    ]
  },
  "eko.seamless": {
    "title": "Eko Seamless",
    "credentials": [
      "INITIATOR_ID",
      "URL",
      "USER_CODE",
      "DEVELOPER_KEY",
      "STATUS_URL",
      "SECRET_KEY"
    ],
    "statusCodes": [
      { "code": "failure", "desc": "Failed" },
      { "code": "FAILURE", "desc": "Failed" },
      { "code": "fail", "desc": "Failed" }
    ]
  },
  "fiserv.nonseamless": {
    "title": "Fiserv Non-Seamless",
    "credentials": [
      "BASE_URL",
      "MERCHANT_ID",
      "TERMINAL_ID",
      "API_KEY",
      "API_SECRET"
    ],
    "statusCodes": [
      { "code": "AUTHORIZED", "desc": "Success" },
      { "code": "CAPTURED", "desc": "Success" },
      { "code": "COMPLETED", "desc": "Success" },
      { "code": "DECLINED", "desc": "Failed" },
      { "code": "FAILED", "desc": "Failed" },
      { "code": "CANCELLED", "desc": "Cancelled" },
      { "code": "VOIDED", "desc": "Failed" },
      { "code": "EXPIRED", "desc": "Failed" },
      { "code": "NOT_AUTHORIZED", "desc": "Failed" }
    ]
  },
  "fiserv.seamless": {
    "title": "Fiserv Seamless",
    "credentials": [
      "BASE_URL",
      "MERCHANT_ID",
      "TERMINAL_ID",
      "WEBHOOK_SECRET",
      "API_SECRET",
      "API_KEY"
    ],
    "statusCodes": [
      { "code": "AUTHORIZED", "desc": "Success" },
      { "code": "CAPTURED", "desc": "Success" },
      { "code": "COMPLETED", "desc": "Success" },
      { "code": "AUTHENTICATION_REQUIRED", "desc": "Pending" },
      { "code": "AUTHENTICATION_PENDING", "desc": "Pending" },
      { "code": "DECLINED", "desc": "Failed" },
      { "code": "FAILED", "desc": "Failed" },
      { "code": "CANCELLED", "desc": "Cancelled" },
      { "code": "VOIDED", "desc": "Failed" },
      { "code": "EXPIRED", "desc": "Failed" },
      { "code": "NOT_AUTHORIZED", "desc": "Failed" }
    ]
  },
  "fiuu.nonseamless": {
    "title": "Fiuu Non-Seamless",
    "credentials": [
      "COUNTRY",
      "URL",
      "MERCHANT_ID",
      "VERIFY_KEY",
      "SECRET_KEY"
    ],
    "statusCodes": [
      { "code": "00", "desc": "Success" },
      { "code": "11", "desc": "Failed" },
      { "code": "22", "desc": "Pending" }
    ]
  },
  "fiuu.seamless": {
    "title": "Fiuu Seamless",
    "credentials": [
      "CHANNEL_TYPE",
      "URL",
      "MERCHANT_ID",
      "VERIFY_KEY",
      "SECRET_KEY"
    ],
    "statusCodes": [
      { "code": "00", "desc": "Success" },
      { "code": "11", "desc": "Failed" },
      { "code": "22", "desc": "Pending" }
    ]
  },
  "flutterwave.nonseamless": {
    "title": "Flutterwave Non-Seamless",
    "credentials": [
      "BASE_URL",
      "SECRET_KEY"
    ],
    "statusCodes": [
      { "code": "successful", "desc": "Success" },
      { "code": "pending", "desc": "Pending" },
      { "code": "failed", "desc": "Failed" },
      { "code": "cancelled", "desc": "Cancelled" },
      { "code": "canceled", "desc": "Cancelled" },
      { "code": "aborted", "desc": "Cancelled" },
      { "code": "abandoned", "desc": "Cancelled" }
    ]
  },
  "flutterwave.seamless": {
    "title": "Flutterwave Seamless",
    "credentials": [
      "BASE_URL",
      "SECRET_KEY",
      "SECRET_HASH",
      "ENCRYPTION_KEY"
    ],
    "statusCodes": [
      { "code": "successful", "desc": "Success" },
      { "code": "pending", "desc": "Pending" },
      { "code": "failed", "desc": "Failed" },
      { "code": "cancelled", "desc": "Cancelled" },
      { "code": "canceled", "desc": "Cancelled" },
      { "code": "aborted", "desc": "Cancelled" },
      { "code": "abandoned", "desc": "Cancelled" }
    ]
  },
  "foxpay.nonseamless": {
    "title": "FoxPay Non-Seamless",
    "credentials": [
      "BASE_URL",
      "MERCHANT_ID",
      "SECRET_KEY"
    ],
    "statusCodes": [
      { "code": "0", "desc": "Success" },
      { "code": "00", "desc": "Success" },
      { "code": "success", "desc": "Success" },
      { "code": "completed", "desc": "Success" },
      { "code": "paid", "desc": "Success" },
      { "code": "pending", "desc": "Pending" },
      { "code": "processing", "desc": "Pending" },
      { "code": "cancel", "desc": "Cancelled" },
      { "code": "FAIL", "desc": "Failed" }
    ]
  },
  "gocardless.nonseamless": {
    "title": "GoCardless Non-Seamless",
    "credentials": [
      "BASE_URL",
      "ACCESS_TOKEN",
      "WEBHOOK_SECRET"
    ],
    "statusCodes": [
      { "code": "fulfilled", "desc": "Success" },
      { "code": "pending", "desc": "Pending" },
      { "code": "ready_to_fulfil", "desc": "Pending" },
      { "code": "pending_submission", "desc": "Success (accepted, unsettled)" },
      { "code": "submitted", "desc": "Success (accepted, unsettled)" },
      { "code": "confirmed", "desc": "Success" },
      { "code": "paid_out", "desc": "Success" },
      { "code": "failed", "desc": "Failed" },
      { "code": "cancelled", "desc": "Cancelled" },
      { "code": "customer_approval_denied", "desc": "Cancelled" },
      { "code": "charged_back", "desc": "Failed (charged back)" }
    ]
  },
  "gr4vy.nonseamless": {
    "title": "Gr4vy Non-Seamless",
    "credentials": [
      "BASE_URL",
      "API_TOKEN",
      "PRIVATE_KEY_PEM",
      "PRIVATE_KEY_ID",
      "HOSTED_URL",
      "WEBHOOK_SECRET",
      "GR4VY_ID",
      "CHECKOUT_SESSION_URL"
    ],
    "statusCodes": [
      { "code": "authorization_succeeded", "desc": "Success" },
      { "code": "capture_succeeded", "desc": "Success" },
      { "code": "capture_pending", "desc": "Success" },
      { "code": "processing", "desc": "Pending" },
      { "code": "buyer_approval_pending", "desc": "Pending" },
      { "code": "cancelled", "desc": "Cancelled" },
      { "code": "buyer_cancelled", "desc": "Cancelled" },
      { "code": "unauthorized", "desc": "Failed (our-end config/request error)" },
      { "code": "forbidden", "desc": "Failed (our-end config/request error)" },
      { "code": "bad_request", "desc": "Failed (our-end config/request error)" },
      { "code": "invalid_request", "desc": "Failed (our-end config/request error)" },
      { "code": "not_found", "desc": "Failed (our-end config/request error)" },
      { "code": "unprocessable_entity", "desc": "Failed (our-end config/request error)" }
    ]
  },
  "gr4vy.seamless": {
    "title": "Gr4vy Seamless",
    "credentials": [
      "BASE_URL",
      "API_TOKEN",
      "PRIVATE_KEY_PEM",
      "PRIVATE_KEY_ID",
      "WEBHOOK_SECRET",
      "GR4VY_ID",
      "ORDER_URL"
    ],
    "statusCodes": [
      { "code": "authorization_succeeded", "desc": "Success" },
      { "code": "capture_succeeded", "desc": "Success" },
      { "code": "capture_pending", "desc": "Success" },
      { "code": "processing", "desc": "Pending" },
      { "code": "buyer_approval_pending", "desc": "Pending (3DS/buyer approval)" },
      { "code": "cancelled", "desc": "Cancelled" },
      { "code": "buyer_cancelled", "desc": "Cancelled" },
      { "code": "unauthorized", "desc": "Failed (our-end config/request error)" },
      { "code": "forbidden", "desc": "Failed (our-end config/request error)" },
      { "code": "bad_request", "desc": "Failed (our-end config/request error)" },
      { "code": "invalid_request", "desc": "Failed (our-end config/request error)" },
      { "code": "not_found", "desc": "Failed (our-end config/request error)" },
      { "code": "unprocessable_entity", "desc": "Failed (our-end config/request error)" }
    ]
  },
  "helcim.nonseamless": {
    "title": "Helcim Non-Seamless",
    "credentials": [
      "BASE_URL",
      "HOSTED_PAY_URL",
      "API_TOKEN"
    ],
    "statusCodes": [
      { "code": "APPROVED", "desc": "Success" },
      { "code": "DECLINED", "desc": "Failed" }
    ]
  },
  "helcim.seamless": {
    "title": "Helcim Seamless",
    "credentials": [
      "BASE_URL",
      "API_TOKEN",
      "WEBHOOK_VERIFIER_TOKEN"
    ],
    "statusCodes": [
      { "code": "APPROVED", "desc": "Success" },
      { "code": "DECLINED", "desc": "Failed" }
    ]
  },
  "hitpay.nonseamless": {
    "title": "HitPay Non-Seamless",
    "credentials": [
      "BASE_URL",
      "API_KEY",
      "SALT"
    ],
    "statusCodes": [
      { "code": "completed", "desc": "Success" },
      { "code": "pending", "desc": "Pending" },
      { "code": "failed", "desc": "Failed" },
      { "code": "expired", "desc": "Cancelled" },
      { "code": "canceled", "desc": "Cancelled" },
      { "code": "cancelled", "desc": "Cancelled" }
    ]
  },
  "hyperswitch.nonseamless": {
    "title": "Hyperswitch Non-Seamless",
    "credentials": [
      "BASE_URL",
      "HOSTED_URL",
      "API_KEY",
      "WEBHOOK_SECRET",
      "PROFILE_ID"
    ],
    "statusCodes": [
      { "code": "succeeded", "desc": "Success" },
      { "code": "requires_capture", "desc": "Success" },
      { "code": "partially_captured", "desc": "Success" },
      { "code": "requires_customer_action", "desc": "Pending (3DS)" },
      { "code": "failed", "desc": "Failed" },
      { "code": "cancelled", "desc": "Cancelled" }
    ]
  },
  "hyperswitch.seamless": {
    "title": "Hyperswitch Seamless",
    "credentials": [
      "BASE_URL",
      "API_KEY",
      "WEBHOOK_SECRET",
       "PROFILE_ID"
    ],
    "statusCodes": [
      { "code": "succeeded", "desc": "Success" },
      { "code": "requires_capture", "desc": "Success" },
      { "code": "partially_captured", "desc": "Success" },
      { "code": "processing", "desc": "Pending" },
      { "code": "requires_customer_action", "desc": "Pending (3DS)" },
      { "code": "failed", "desc": "Failed" },
      { "code": "cancelled", "desc": "Cancelled" }
    ]
  },
  "instamojo.nonseamless": {
    "title": "Instamojo Non-Seamless",
    "credentials": [
      "BASE_URL",
      "API_KEY",
      "AUTH_TOKEN",
      "SALT"
    ],
    "statusCodes": [
      { "code": "Credit", "desc": "Success" },
      { "code": "Failed", "desc": "Failed" },
      { "code": "Refunded", "desc": "Refunded" },
      { "code": "Chargeback", "desc": "Failed (chargeback)" },
      { "code": "Disputed", "desc": "Failed (disputed)" }
    ]
  },
  "intasend.nonseamless": {
    "title": "IntaSend Non-Seamless",
    "credentials": [
      "BASE_URL",
      "WEBHOOK_CHALLENGE",
      "SECRET_KEY",
      "PUBLISHABLE_KEY"
    ],
    "statusCodes": [
      { "code": "COMPLETE", "desc": "Success" },
      { "code": "PENDING", "desc": "Pending" },
      { "code": "PROCESSING", "desc": "Pending" },
      { "code": "RETRY", "desc": "Pending" },
      { "code": "FAILED", "desc": "Failed" },
      { "code": "CANCELLED", "desc": "Cancelled" }
    ]
  },
  "klarna.nonseamless": {
    "title": "Klarna Non-Seamless",
    "credentials": [
      "BASE_URL",
      "USERNAME",
      "PASSWORD",
      "PURCHASE_COUNTRY",
      "LOCALE"
    ],
    "statusCodes": [
      { "code": "AUTHORIZED", "desc": "Success" },
      { "code": "CAPTURED", "desc": "Success" },
      { "code": "PART_CAPTURED", "desc": "Partially Captured (Success)" },
      { "code": "COMPLETED", "desc": "Success (HPP session)" },
      { "code": "FRAUD_RISK_ACCEPTED", "desc": "Success" },
      { "code": "CANCELLED", "desc": "Cancelled" },
      { "code": "BACK", "desc": "Cancelled (customer went back)" },
      { "code": "REJECTED", "desc": "Failed (fraud rejected)" },
      { "code": "FRAUD_RISK_REJECTED", "desc": "Failed (fraud rejected)" },
      { "code": "FRAUD_RISK_STOPPED", "desc": "Failed (fraud stopped)" },
      { "code": "BAD_VALUE", "desc": "Failed (validation error)" },
      { "code": "MISSING_FIELD", "desc": "Failed (validation error)" },
      { "code": "VALIDATION_ERROR", "desc": "Failed (validation error)" },
      { "code": "UNSUPPORTED_MEDIA_TYPE", "desc": "Failed (validation error)" }
    ]
  },
  "magnati.nonseamless": {
    "title": "Magnati Non-Seamless",
    "credentials": [
      "MERCHANT_ID",
      "STATUS_URL",
      "ORDER_URL",
      "REFUND_URL",
      "API_KEY",
      "ACCESS_CODE"
    ],
    "statusCodes": [
      { "code": "PURCHASED", "desc": "Success" },
      { "code": "CAPTURED", "desc": "Success" },
      { "code": "AUTHORISED", "desc": "Success" },
      { "code": "DECLINED", "desc": "Failed (declined)" },
      { "code": "FAILED", "desc": "Failed" },
      { "code": "EXPIRED", "desc": "Failed (expired)" },
      { "code": "CANCELLED", "desc": "Cancelled" },
      { "code": "ERROR", "desc": "Failed (request error)" }
    ]
  },
  "magnati.seamless": {
    "title": "Magnati Seamless",
    "credentials": [
      "MERCHANT_ID",
      "STATUS_URL",
      "REFUND_URL",
      "ORDER_URL",
      "API_KEY",
      "ACCESS_CODE"
    ],
    "statusCodes": [
      { "code": "PURCHASED", "desc": "Success" },
      { "code": "CAPTURED", "desc": "Success" },
      { "code": "AUTHORISED", "desc": "Success" },
      { "code": "DECLINED", "desc": "Failed (declined)" },
      { "code": "FAILED", "desc": "Failed" },
      { "code": "EXPIRED", "desc": "Failed (expired)" },
      { "code": "CANCELLED", "desc": "Cancelled" },
      { "code": "ERROR", "desc": "Failed (request error)" }
    ]
  },
  "mamo.nonseamless": {
    "title": "Mamo Non-Seamless",
    "credentials": [
      "BASE_URL",
      "API_KEY",
      "WEBHOOK_SECRET"
    ],
    "statusCodes": [
      { "code": "captured", "desc": "Success" },
      { "code": "paid", "desc": "Success" },
      { "code": "cancelled", "desc": "Cancelled" },
      { "code": "canceled", "desc": "Cancelled" },
      { "code": "failed", "desc": "Failed" }
    ]
  },
  "metapay.seamless": {
    "title": "Metapay Seamless",
    "credentials": [
      "URL",
      "API_KEY",
      "SECRET",
      "EWALLET"
    ],
    "statusCodes": [
      { "code": "SUCCESS", "desc": "Success" },
      { "code": "failure", "desc": "Failed (payout result)" },
      { "code": "FAILURE", "desc": "Failed (status)" },
      { "code": "fail", "desc": "Failed (status)" }
    ]
  },
  "mollie.nonseamless": {
    "title": "Mollie Non-Seamless",
    "credentials": [
      "BASE_URL",
      "API_KEY"
    ],
    "statusCodes": [
      { "code": "paid", "desc": "Success" },
      { "code": "open", "desc": "Pending" },
      { "code": "pending", "desc": "Pending" },
      { "code": "authorized", "desc": "Pending (authorized, in progress)" },
      { "code": "failed", "desc": "Failed" },
      { "code": "canceled", "desc": "Cancelled" },
      { "code": "expired", "desc": "Failed (expired)" }
    ]
  },
  "momo.nonseamless": {
    "title": "MoMo Non-Seamless",
    "credentials": [
      "BASE_URL",
      "PARTNER_CODE",
      "ACCESS_KEY",
      "SECRET_KEY"
    ],
    "statusCodes": [
      { "code": "0", "desc": "Success" },
      { "code": "1006", "desc": "Cancelled (declined by customer on wallet)" },
      { "code": "1000", "desc": "Pending (waiting for user)" },
      { "code": "7000", "desc": "Pending (processing)" },
      { "code": "7002", "desc": "Pending (processing)" },
      { "code": "9000", "desc": "Pending (authorized)" }
    ]
  },
  "montypay.nonseamless": {
    "title": "MontyPay Non-Seamless",
    "credentials": [
      "BASE_URL",
      "MERCHANT_KEY",
      "PASSWORD"
    ],
    "statusCodes": [
      { "code": "success", "desc": "Success" },
      { "code": "settled", "desc": "Success" },
      { "code": "accepted", "desc": "Success (refund accepted)" },
      { "code": "pending", "desc": "Pending" },
      { "code": "prepare", "desc": "Pending" },
      { "code": "redirect", "desc": "Pending (redirect)" },
      { "code": "3ds", "desc": "Pending (3DS)" },
      { "code": "cancel", "desc": "Cancelled" },
      { "code": "canceled", "desc": "Cancelled" },
      { "code": "cancelled", "desc": "Cancelled" },
      { "code": "refunded", "desc": "Refunded" },
      { "code": "refund", "desc": "Refunded" }
    ]
  },
  "montypay.seamless": {
    "title": "MontyPay Seamless",
    "credentials": [
      "BASE_URL",
      "MERCHANT_KEY",
      "PASSWORD"
    ],
    "statusCodes": [
      { "code": "success", "desc": "Success" },
      { "code": "settled", "desc": "Success" },
      { "code": "accepted", "desc": "Success (refund accepted)" },
      { "code": "pending", "desc": "Pending" },
      { "code": "prepare", "desc": "Pending" },
      { "code": "redirect", "desc": "Pending (redirect)" },
      { "code": "3ds", "desc": "Pending (3DS)" },
      { "code": "cancel", "desc": "Cancelled" },
      { "code": "canceled", "desc": "Cancelled" },
      { "code": "cancelled", "desc": "Cancelled" },
      { "code": "declined", "desc": "Failed (declined)" },
      { "code": "refunded", "desc": "Refunded" },
      { "code": "refund", "desc": "Refunded" }
    ]
  },
  "mpesa.nonseamless": {
    "title": "M-Pesa Non-Seamless",
    "credentials": [
      "BASE_URL",
      "CONSUMER_KEY",
      "CONSUMER_SECRET",
      "SHORTCODE",
      "PASSKEY",
      "INITIATOR_NAME",
      "SECURITY_CREDENTIAL"
    ],
    "statusCodes": [
      { "code": "0", "desc": "Success" },
      { "code": "CAPTURED", "desc": "Success (webhook mapped)" },
      { "code": "1032", "desc": "Cancelled (cancelled by user on phone)" },
      { "code": "1037", "desc": "Failed (timeout, no response)" },
      { "code": "1031", "desc": "Failed (timeout, no response)" },
      { "code": "FAIL", "desc": "Failed (webhook mapped)" }
    ]
  },
  "myfatoorah.seamless": {
    "title": "MyFatoorah Seamless",
    "credentials": [
      "API_URL",
      "API_KEY",
      "PAYMENT_METHOD_ID"
    ],
    "statusCodes": [
      { "code": "Paid", "desc": "Success (invoice paid)" },
      { "code": "Pending", "desc": "Pending" },
      { "code": "Failed", "desc": "Failed" },
      { "code": "Expired", "desc": "Failed (invoice expired)" },
      { "code": "REFUND_PENDING", "desc": "Refunded (pending)" }
    ]
  },
  "neopay.nonseamless": {
    "title": "NEOPAY Non-Seamless",
    "credentials": [
      "MERCHANT_ID",
      "STATUS_URL",
      "ORDER_URL",
      "REFUND_URL",
      "TOKEN_URL",
      "API_KEY",
      "SECRET_KEY"
    ],
    "statusCodes": [
      { "code": "CAPTURED", "desc": "Success" },
      { "code": "AUTHORIZED", "desc": "Success" },
      { "code": "SUCCESS", "desc": "Success" },
      { "code": "DECLINED", "desc": "Failed" },
      { "code": "FAILED", "desc": "Failed" },
      { "code": "EXPIRED", "desc": "Cancelled" },
      { "code": "CANCELLED", "desc": "Cancelled" }
    ]
  },
  "neopay.seamless": {
    "title": "NEOPAY Seamless",
    "credentials": [
      "MERCHANT_ID",
      "STATUS_URL",
      "ORDER_URL",
      "REFUND_URL",
      "TOKEN_URL",
      "API_KEY",
      "SECRET_KEY"
    ],
    "statusCodes": [
      { "code": "CAPTURED", "desc": "Success" },
      { "code": "AUTHORIZED", "desc": "Success" },
      { "code": "SUCCESS", "desc": "Success" },
      { "code": "DECLINED", "desc": "Failed" },
      { "code": "FAILED", "desc": "Failed" },
      { "code": "EXPIRED", "desc": "Cancelled" },
      { "code": "CANCELLED", "desc": "Cancelled" }
    ]
  },
  "nexi.nonseamless": {
    "title": "Nexi Non-Seamless",
    "credentials": [
      "BASE_URL",
      "CURRENCY",
      "URL",
      "STATUS_URL",
      "REFUND_URL",
      "TEST_MODE",
      "ALIAS",
      "SECRET_KEY"
    ],
    "statusCodes": [
      { "code": "OK", "desc": "Success" },
      { "code": "0", "desc": "Success (codiceEsito OK)" },
      { "code": "KO", "desc": "Failed" },
      { "code": "ERRORE", "desc": "Failed" },
      { "code": "ANNULLO", "desc": "Cancelled (customer cancelled on hosted page)" },
      { "code": "116", "desc": "Failed (3DS authentication failed)" },
      { "code": "117", "desc": "Failed (declined by issuer)" }
    ]
  },
  "nexi.seamless": {
    "title": "Nexi Seamless",
    "credentials": [
      "BASE_URL",
      "CURRENCY",
      "STATUS_URL",
      "REFUND_URL",
      "ORDER_URL",
      "TEST_MODE",
      "ALIAS",
      "SECRET_KEY"
    ],
    "statusCodes": [
      { "code": "OK", "desc": "Success" },
      { "code": "0", "desc": "Success (codiceEsito OK)" },
      { "code": "KO", "desc": "Failed" },
      { "code": "ERRORE", "desc": "Failed" },
      { "code": "ANNULLO", "desc": "Cancelled (customer cancelled)" },
      { "code": "116", "desc": "Failed (3DS authentication failed)" },
      { "code": "117", "desc": "Failed (declined by issuer)" }
    ]
  },
  "nganluong.nonseamless": {
    "title": "NganLuong Non-Seamless",
    "credentials": [
      "MERCHANT_ID",
      "MERCHANT_PASSWORD",
      "RECEIVER_EMAIL"
    ],
    "statusCodes": [
      { "code": "00", "desc": "Success" },
      { "code": "01", "desc": "Pending" }
    ]
  },
  "nmi.nonseamless": {
    "title": "NMI Non-Seamless",
    "credentials": [
      "BASE_URL",
      "SIGNING_KEY",
      "API_KEY",
      "SECURITY_KEY"
    ],
    "statusCodes": [
      { "code": "1", "desc": "Success (three-step result / response approved)" },
      { "code": "2", "desc": "Failed (declined)" },
      { "code": "3", "desc": "Failed (error / system or data error)" },
      { "code": "failed", "desc": "Failed" },
      { "code": "canceled", "desc": "Cancelled" },
      { "code": "abandoned", "desc": "Cancelled (abandoned)" }
    ]
  },
  "nmi.seamless": {
    "title": "NMI Seamless",
    "credentials": [
      "BASE_URL",
      "SIGNING_KEY",
      "SECURITY_KEY"
    ],
    "statusCodes": [
      { "code": "1", "desc": "Success (approved)" },
      { "code": "2", "desc": "Failed (declined)" },
      { "code": "3", "desc": "Failed (error / system or data error)" },
      { "code": "failed", "desc": "Failed" },
      { "code": "canceled", "desc": "Cancelled" },
      { "code": "abandoned", "desc": "Cancelled (abandoned)" }
    ]
  },
  "nuvei.nonseamless": {
    "title": "Nuvei Non-Seamless",
    "credentials": [
      "MERCHANT_ID",
      "MERCHANT_SITE_ID",
      "SECRET_KEY",
      "BASE_URL",
      "CASHIER_PATH",
      "NOTIFY_URL",
      "REFUND_URL",
      "TRANSACTION_DETAILS_URL"
    ],
    "statusCodes": STATUS_CODES.NUVEI_EXTENSIVE
  },
  "nuvei.seamless": {
    "title": "Nuvei Seamless",
    "credentials": [
      "MERCHANT_ID",
      "MERCHANT_SITE_ID",
      "SECRET_KEY",
      "BASE_URL",
      "SESSION_URL",
      "INIT_PAYMENT_URL",
      "PAYMENT_URL",
      "STATUS_URL",
      "REFUND_URL",
      "TRANSACTION_DETAILS_URL",
      "NOTIFY_URL",
      "ENABLE_3DS_INIT"
    ],
    "statusCodes": STATUS_CODES.NUVEI_EXTENSIVE
  },
  "onepay.nonseamless": {
    "title": "OnePay Non-Seamless",
    "credentials": [
      "BASE_URL",
      "ACCESS_CODE",
      "MERCHANT_ID",
      "HASH_SECRET"
    ],
    "statusCodes": [
      { "code": "0", "desc": "Success (approved)" },
      { "code": "1", "desc": "Failed (bank declined the transaction)" },
      { "code": "2", "desc": "Failed (issuer rejected the transaction)" },
      { "code": "3", "desc": "Failed (no response from issuing bank)" },
      { "code": "4", "desc": "Failed (expired card / invalid expiry)" },
      { "code": "5", "desc": "Failed (insufficient funds)" },
      { "code": "6", "desc": "Failed (error communicating with issuing bank)" },
      { "code": "7", "desc": "Failed (payment server processing error)" },
      { "code": "8", "desc": "Failed (card type not supported)" },
      { "code": "9", "desc": "Failed (card issuer declined)" },
      { "code": "99", "desc": "Cancelled (cancelled by customer on OnePay page)" },
      { "code": "B", "desc": "Failed (3-D Secure authentication failed)" },
      { "code": "F", "desc": "Failed (3-D Secure authentication failed)" }
    ]
  },
  "open.nonseamless": {
    "title": "Open Non-Seamless",
    "credentials": [
      "BASE_URL",
      "AUTH_SCHEME",
      "HOSTED_URL",
      "ACCESS_KEY",
      "SECRET_KEY"
    ],
    "statusCodes": [
      { "code": "captured", "desc": "Success" },
      { "code": "paid", "desc": "Success" },
      { "code": "success", "desc": "Success" },
      { "code": "successful", "desc": "Success" },
      { "code": "failed", "desc": "Failed" },
      { "code": "failure", "desc": "Failed" },
      { "code": "cancelled", "desc": "Cancelled" },
      { "code": "canceled", "desc": "Cancelled" },
      { "code": "expired", "desc": "Cancelled (expired)" }
    ]
  },
  "pay10.nonseamless": {
    "title": "Pay10 Non-Seamless",
    "credentials": [
      "MERCHANT_ID",
      "KEY",
      "SALT",
      "URL"
    ],
    "statusCodes": [
      { "code": "SUCCESS", "desc": "Success" },
      { "code": "FAILED", "desc": "Failed" },
      { "code": "FAILURE", "desc": "Failed" },
      { "code": "CANCELLED", "desc": "Cancelled" },
      { "code": "ABORTED", "desc": "Cancelled (aborted)" },
      { "code": "T0", "desc": "Failed (3DS authentication-related)" },
      { "code": "T2", "desc": "Failed (3DS authentication-related)" }
    ]
  },
  "payby.nonseamless": {
    "title": "PayBy Non-Seamless",
    "credentials": [
      "PRIVATE_KEY_PEM",
      "PAYBY_PUBLIC_KEY_PEM",
      "BASE_URL",
      "PAY_SCENE_CODE",
      "PARTNER_ID"
    ],
    "statusCodes": [
      { "code": "PAID", "desc": "Success" },
      { "code": "SUCCESS", "desc": "Success" },
      { "code": "SETTLED", "desc": "Success" },
      { "code": "FAIL", "desc": "Failed" },
      { "code": "FAILED", "desc": "Failed" },
      { "code": "CLOSED", "desc": "Failed (closed)" },
      { "code": "CANCELLED", "desc": "Cancelled" },
      { "code": "CANCELED", "desc": "Cancelled" },
      { "code": "EXPIRED", "desc": "Cancelled (expired)" }
    ]
  },
  "payfort.nonseamless": {
    "title": "PayFort Non-Seamless",
    "credentials": [
      "SHA_TYPE",
      "URL",
      "IS_LIVE",
      "ACCESS_CODE",
      "MERCHANT_IDENTIFIER",
      "SHA_REQUEST_PHRASE",
      "API_URL",
      "SHA_RESPONSE_PHRASE"
    ],
    "statusCodes": [
      { "code": "14", "desc": "Success (purchase)" },
      { "code": "02", "desc": "Success (authorization)" },
      { "code": "04", "desc": "Success (capture)" },
      { "code": "01", "desc": "Pending" },
      { "code": "10", "desc": "Pending" },
      { "code": "19", "desc": "Pending/on-hold" },
      { "code": "20", "desc": "Pending/on-hold" },
      { "code": "06", "desc": "Refunded" }
    ]
  },
  "payfort.seamless": {
    "title": "PayFort Seamless",
    "credentials": [
      "SHA_TYPE",
      "SHA_RESPONSE_PHRASE",
      "ACCESS_CODE",
      "MERCHANT_IDENTIFIER",
      "SHA_REQUEST_PHRASE",
      "API_URL",
      "IS_LIVE"
    ],
    "statusCodes": [
      { "code": "14", "desc": "Success (purchase)" },
      { "code": "02", "desc": "Success (authorization)" },
      { "code": "04", "desc": "Success (capture)" },
      { "code": "01", "desc": "Pending" },
      { "code": "10", "desc": "Pending" },
      { "code": "19", "desc": "Pending/on-hold" },
      { "code": "20", "desc": "Pending/on-hold" },
      { "code": "06", "desc": "Refunded" }
    ]
  },
  "payhero.nonseamless": {
    "title": "PayHero Non-Seamless",
    "credentials": [
      "BASE_URL",
      "API_USERNAME",
      "API_PASSWORD",
      "CHANNEL_ID"
    ],
    "statusCodes": [
      { "code": "SUCCESS", "desc": "Success" },
      { "code": "QUEUED", "desc": "Pending" },
      { "code": "PENDING", "desc": "Pending" },
      { "code": "FAILED", "desc": "Failed" }
    ]
  },
  "payoo.nonseamless": {
    "title": "Payoo Non-Seamless",
    "credentials": [
      "URL",
      "SHOP_ID",
      "SECRET_KEY",
      "CHECKSUM_KEY",
      "API_USERNAME"
    ],
    "statusCodes": [
      { "code": "1", "desc": "Success" },
      { "code": "success", "desc": "Success" },
      { "code": "0", "desc": "Pending" },
      { "code": "pending", "desc": "Pending" },
      { "code": "processing", "desc": "Pending" }
    ]
  },
  "paypal.nonseamless": {
    "title": "PayPal Non-Seamless",
    "credentials": [
      "BASE_URL",
      "CLIENT_ID",
      "CLIENT_SECRET",
      "WEBHOOK_ID"
    ],
    "statusCodes": [
      { "code": "COMPLETED", "desc": "Success" },
      { "code": "APPROVED", "desc": "Approved (pending capture)" },
      { "code": "CREATED", "desc": "Pending (not approved)" },
      { "code": "SAVED", "desc": "Pending (not approved)" },
      { "code": "PAYER_ACTION_REQUIRED", "desc": "Pending (not approved)" },
      { "code": "VOIDED", "desc": "Failed" },
      { "code": "DECLINED", "desc": "Failed" },
      { "code": "FAILED", "desc": "Failed" }
    ]
  },
  "paypal.seamless": {
    "title": "PayPal Seamless",
    "credentials": [
      "BASE_URL",
      "CLIENT_ID",
      "CLIENT_SECRET",
      "WEBHOOK_ID"
    ],
    "statusCodes": [
      { "code": "COMPLETED", "desc": "Success" },
      { "code": "APPROVED", "desc": "Approved (pending capture)" },
      { "code": "CREATED", "desc": "Pending (not approved)" },
      { "code": "SAVED", "desc": "Pending (not approved)" },
      { "code": "PAYER_ACTION_REQUIRED", "desc": "Pending (3DS/not approved)" },
      { "code": "VOIDED", "desc": "Failed" },
      { "code": "DECLINED", "desc": "Failed" },
      { "code": "FAILED", "desc": "Failed" }
    ]
  },
  "paystack.nonseamless": {
    "title": "Paystack Non-Seamless",
    "credentials": [
      "BASE_URL",
      "SECRET_KEY"
    ],
    "statusCodes": [
      { "code": "success", "desc": "Success" },
      { "code": "ongoing", "desc": "Pending" },
      { "code": "pending", "desc": "Pending" },
      { "code": "processing", "desc": "Pending" },
      { "code": "queued", "desc": "Pending" },
      { "code": "failed", "desc": "Failed" },
      { "code": "abandoned", "desc": "Cancelled (abandoned)" },
      { "code": "reversed", "desc": "Failed (reversed)" }
    ]
  },
  "paystack.seamless": {
    "title": "Paystack Seamless",
    "credentials": [
      "SECRET_KEY",
      "BASE_URL"
    ],
    "statusCodes": [
      { "code": "success", "desc": "Success" },
      { "code": "open_url", "desc": "Pending (3DS/redirect)" },
      { "code": "send_otp", "desc": "Pending (customer input required)" },
      { "code": "send_pin", "desc": "Pending (customer input required)" },
      { "code": "send_phone", "desc": "Pending (customer input required)" },
      { "code": "send_birthday", "desc": "Pending (customer input required)" },
      { "code": "send_address", "desc": "Pending (customer input required)" },
      { "code": "pending", "desc": "Pending" },
      { "code": "failed", "desc": "Failed" },
      { "code": "abandoned", "desc": "Cancelled (abandoned)" },
      { "code": "reversed", "desc": "Failed (reversed)" }
    ]
  },
  "pesakit.nonseamless": {
    "title": "PesaKit Non-Seamless",
    "credentials": [
      "BASE_URL",
      "CLIENT_ID",
      "CLIENT_SECRET",
      "API_KEY"
    ],
    "statusCodes": [
      { "code": "SUCCESS", "desc": "Success" },
      { "code": "PENDING", "desc": "Pending" },
      { "code": "FAILED", "desc": "Failed" }
    ]
  },
  "pesalink.nonseamless": {
    "title": "PesaLink Non-Seamless",
    "credentials": [
      "BASE_URL",
      "API_KEY",
      "COLLECTING_ACCOUNT"
    ],
    "statusCodes": [
      { "code": "SUCCESS", "desc": "Success" },
      { "code": "COMPLETED", "desc": "Success" },
      { "code": "PENDING", "desc": "Pending" },
      { "code": "PROCESSING", "desc": "Pending" },
      { "code": "INITIATED", "desc": "Pending" },
      { "code": "CANCELLED", "desc": "Cancelled" },
      { "code": "FAILED", "desc": "Failed" }
    ]
  },
  "pesapal.nonseamless": {
    "title": "Pesapal Non-Seamless",
    "credentials": [
      "BASE_URL",
      "CONSUMER_KEY",
      "CONSUMER_SECRET",
      "REFUND_USERNAME",
      "IPN_ID"
    ],
    "statusCodes": [
      { "code": "1", "desc": "Success (COMPLETED)" },
      { "code": "0", "desc": "Failed (INVALID - not completed by customer)" },
      { "code": "2", "desc": "Failed" },
      { "code": "3", "desc": "Reversed" },
      { "code": "completed", "desc": "Success" },
      { "code": "invalid", "desc": "Failed (not completed)" },
      { "code": "failed", "desc": "Failed" },
      { "code": "reversed", "desc": "Reversed" }
    ]
  },
  "phonepe.nonseamless": {
    "title": "PhonePe Non-Seamless",
    "credentials": [
      "BASE_URL",
      "SALT_KEY",
      "SALT_INDEX",
      "MERCHANT_ID",
      "CLIENT_ID",
      "CLIENT_VERSION",
      "CLIENT_SECRET"
    ],
    "statusCodes": [
      
      { "code": "COMPLETED", "desc": "CAPTURED" },
      { "code": "PENDING", "desc": "PENDING" },
      { "code": "FAILED", "desc": "FAILED" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "EXPIRED", "desc": "TIMEOUT" },
    ]
  },
  "phonepe.seamless": {
    "title": "PhonePe Seamless",
    "credentials": [
      "BASE_URL",
      "SALT_KEY",
      "SALT_INDEX",
      "MERCHANT_ID",
      "CLIENT_ID",
      "CLIENT_VERSION",
      "CLIENT_SECRET"
    ],
    "statusCodes": [
      { "code": "PAYMENT_SUCCESS", "desc": "Success" },
      { "code": "PAYMENT_PENDING", "desc": "Pending" },
      { "code": "PAYMENT_INITIATED", "desc": "Pending" },
      { "code": "PAYMENT_ERROR", "desc": "Failed" },
      { "code": "PAYMENT_DECLINED", "desc": "Failed (Declined)" },
      { "code": "TIMED_OUT", "desc": "Failed (Timed out)" },
      { "code": "PAYMENT_CANCELLED", "desc": "Cancelled" },
      { "code": "TRANSACTION_CANCELLED", "desc": "Cancelled" },
      { "code": "ZA", "desc": "Failed (Declined by customer - UPI)" },
      { "code": "ZM", "desc": "Failed (Invalid UPI PIN)" },
      { "code": "BAD_REQUEST", "desc": "Failed (Bad request)" },
      { "code": "INVALID_REQUEST", "desc": "Failed (Invalid request)" },
      { "code": "AUTHORIZATION_FAILED", "desc": "Failed (Authorization failed)" },
      { "code": "INVALID_VPA", "desc": "Failed (Invalid VPA)" },
      { "code": "X_VERIFY_MISMATCH", "desc": "Failed (Signature mismatch)" },
      { "code": "COMPLETED", "desc": "CAPTURED" },
      { "code": "PENDING", "desc": "PENDING" },
      { "code": "FAILED", "desc": "FAILED" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "EXPIRED", "desc": "TIMEOUT" },
    ]
  },
  "pinelabs.nonseamless": {
    "title": "Pine Labs Non-Seamless",
    "credentials": [
      "BASE_URL",
      "CLIENT_ID",
      "CLIENT_SECRET",
      "WEBHOOK_SECRET",
      "MID"
    ],
    "statusCodes": [
      { "code": "PROCESSED", "desc": "Success" },
      { "code": "COMPLETED", "desc": "Success" },
      { "code": "CAPTURED", "desc": "Success" },
      { "code": "FAILED", "desc": "Failed" },
      { "code": "CANCELLED", "desc": "Cancelled" },
      { "code": "EXPIRED", "desc": "Failed (Expired)" },
      { "code": "AUTHORIZED", "desc" : "Inprogress" },
      { "code": "PROCESSED", "desc" : "Captured" }

    ]
  },
  "pinelabs.seamless": {
    "title": "Pine Labs Seamless",
    "credentials": [
      "BASE_URL",
      "CLIENT_ID",
      "CLIENT_SECRET",
      "WEBHOOK_SECRET",
      "MID"
    ],
    "statusCodes": [
      { "code": "PROCESSED", "desc": "Success" },
      { "code": "COMPLETED", "desc": "Success" },
      { "code": "CAPTURED", "desc": "Success" },
      { "code": "PENDING", "desc": "Pending" },
      { "code": "AUTHORIZED", "desc": "Pending (Authorized)" },
      { "code": "FAILED", "desc": "Failed" },
      { "code": "CANCELLED", "desc": "Cancelled" },
      { "code": "EXPIRED", "desc": "Failed (Expired)" },
      { "code": "AUTHORIZED", "desc" : "Inprogress" },
      { "code": "PROCESSED", "desc" : "Captured" }
    ]
  },
  "primer.nonseamless": {
    "title": "Primer Non-Seamless",
    "credentials": [
      "BASE_URL",
      "API_KEY",
      "API_VERSION",
      "HOSTED_URL",
      "WEBHOOK_SECRET"
    ],
    "statusCodes": [
      { "code": "SETTLED", "desc": "Success" },
      { "code": "AUTHORIZED", "desc": "Success (Authorized)" },
      { "code": "SETTLING", "desc": "Pending" },
      { "code": "PENDING", "desc": "Pending" },
      { "code": "DECLINED", "desc": "Failed (Declined)" },
      { "code": "FAILED", "desc": "Failed" },
      { "code": "CANCELLED", "desc": "Cancelled" }
    ]
  },
  "rapyd.nonseamless": {
    "title": "Rapyd Non-Seamless",
    "credentials": [
      "COUNTRY",
      "BASE_URL",
      "WEBHOOK_PATH",
      "ACCESS_KEY",
      "SECRET_KEY"
    ],
    "statusCodes": [
      { "code": "CLO", "desc": "Success (paid)" },
      { "code": "ACT", "desc": "Pending" },
      { "code": "CAN", "desc": "Cancelled" },
      { "code": "EXP", "desc": "Failed (Expired)" },
      { "code": "ERR", "desc": "Failed (Declined)" },
      { "code": "REJ", "desc": "Failed (Rejected)" }
    ]
  },
  "rapyd.seamless": {
    "title": "Rapyd Seamless",
    "credentials": [
      "CARD_METHOD_TYPE",
      "COUNTRY",
      "BASE_URL",
      "WEBHOOK_PATH",
      "ACCESS_KEY",
      "SECRET_KEY"
    ],
    "statusCodes": [
      { "code": "CLO", "desc": "Success (paid)" },
      { "code": "ACT", "desc": "Pending (3DS)" },
      { "code": "CAN", "desc": "Cancelled" },
      { "code": "EXP", "desc": "Failed (Expired)" },
      { "code": "ERR", "desc": "Failed (Declined)" },
      { "code": "REJ", "desc": "Failed (Rejected)" },
      { "code": "COM", "desc": "Refunded (completed)" }
    ]
  },
  "razorpaysubscription.nonseamless": {
    "title": "Razorpay Subscription Non-Seamless",
    "credentials": [
      "RAZORPAY_AUTHENTICATION",
      "RAZORPAY_URL"
    ],
    "statusCodes": [
      { "code": "SUCCESS", "desc": "Success" },
      { "code": "PENDING", "desc": "PENDING" },
      { "code": "FAILED", "desc": "FAILED" },
      { "code": "REJECTED", "desc": "REJECTED" }
    ]
  },
  "smartpay.nonseamless": {
    "title": "SmartPay Non-Seamless",
    "credentials": [
      "BASE_URL",
      "SECRET_KEY",
      "MERCHANT_ID",
      "API_KEY"
    ],
    "statusCodes": [
      { "code": "SUCCESS", "desc": "Success" },
      { "code": "PAID", "desc": "Success" },
      { "code": "COMPLETED", "desc": "Success" },
      { "code": "CAPTURED", "desc": "Success" },
      { "code": "FAILED", "desc": "Failed" },
      { "code": "DECLINED", "desc": "Failed (Declined)" },
      { "code": "CANCELLED", "desc": "Cancelled" },
      { "code": "CANCELED", "desc": "Cancelled" },
      { "code": "USER_CANCELLED", "desc": "Cancelled (by customer)" },
      { "code": "USER_CANCEL", "desc": "Cancelled (by customer)" },
      { "code": "EXPIRED", "desc": "Failed (Expired)" }
    ]
  },
  "spreedly.nonseamless": {
    "title": "Spreedly Non-Seamless",
    "credentials": [
      "GATEWAY_TOKEN",
      "URL",
      "ENVIRONMENT_KEY",
      "ACCESS_SECRET"
    ],
    "statusCodes": [
      { "code": "succeeded", "desc": "Success" },
      { "code": "failed", "desc": "Failed" },
      { "code": "gateway_processing_failed", "desc": "Failed (Gateway processing failed)" },
      { "code": "gateway_setup_failed", "desc": "Failed (Gateway setup failed)" }
    ]
  },
  "spreedly.seamless": {
    "title": "Spreedly Seamless",
    "credentials": [
      "GATEWAY_TOKEN",
      "URL",
      "ENVIRONMENT_KEY",
      "ACCESS_SECRET"
    ],
    "statusCodes": [
      { "code": "succeeded", "desc": "Success" },
      { "code": "pending", "desc": "Pending" },
      { "code": "failed", "desc": "Failed" },
      { "code": "gateway_processing_failed", "desc": "Failed" },
      { "code": "gateway_setup_failed", "desc": "Failed" }
    ]
  },
  "square.nonseamless": {
    "title": "Square Non-Seamless",
    "credentials": [
      "BASE_URL",
      "SQUARE_VERSION",
      "ACCESS_TOKEN",
      "NOTIFICATION_URL",
      "LOCATION_ID",
      "SIGNATURE_KEY"
    ],
    "statusCodes": [
      { "code": "COMPLETED", "desc": "Success" },
      { "code": "APPROVED", "desc": "Success" },
      { "code": "OPEN", "desc": "Pending" },
      { "code": "CANCELED", "desc": "Cancelled" },
      { "code": "FAILED", "desc": "Failed" },
      { "code": "REJECTED", "desc": "Rejected" }
    ]
  },
  "stax.nonseamless": {
    "title": "Stax Non-Seamless",
    "credentials": [
      "BASE_URL",
      "PAY_URL_BASE",
      "API_KEY"
    ],
    "statusCodes": [
      { "code": "PAID", "desc": "Success" },
      { "code": "DRAFT", "desc": "Pending" },
      { "code": "SENT", "desc": "Pending" },
      { "code": "VIEWED", "desc": "Pending" },
      { "code": "PARTIALLY APPLIED", "desc": "Pending" },
      { "code": "ATTEMPTED", "desc": "Failed" },
      { "code": "VOID", "desc": "Cancelled" },
      { "code": "DELETED", "desc": "Cancelled" },
      { "code": "REFUNDED", "desc": "Refunded" }
    ]
  },
  "stripe.nonseamless": {
    "title": "Stripe Non-Seamless",
    "credentials": [
      "STATUS_URL",
      "CHECKOUT_URL",
      "REFUND_URL",
      "SECRET_KEY",
      "API_VERSION",
      "WEBHOOK_SECRET"
    ],
    "statusCodes": [
      { "code": "paid", "desc": "Success" },
      { "code": "no_payment_required", "desc": "Success" },
      { "code": "complete", "desc": "Success" },
      { "code": "open", "desc": "Pending" },
      { "code": "unpaid", "desc": "Pending" },
      { "code": "expired", "desc": "Failed (session expired)" },
      { "code": "session_expired", "desc": "Failed (session expired)" },
      { "code": "async_payment_failed", "desc": "Failed" },
      { "code": "payment_intent_authentication_failure", "desc": "Failed (3DS authentication)" },
      { "code": "card_error", "desc": "Failed (card declined)" }
    ]
  },
  "telr.seamless": {
    "title": "Telr Seamless",
    "credentials": [
      "STORE_ID",
      "AUTH_KEY",
      "TEST",
      "URL"
    ],
    "statusCodes": [
      { "code": "SUCCESS", "desc": "Success" },
      { "code": "PENDING", "desc": "PENDING" },
      { "code": "FAILED", "desc": "FAILED" },
      { "code": "REJECTED", "desc": "REJECTED" }
    ]
  },
  "tuma.nonseamless": {
    "title": "Tuma Non-Seamless",
    "credentials": [
      "AUTH_SCHEME",
      "BASE_URL",
      "CLIENT_ID",
      "CLIENT_SECRET",
      "API_KEY"
    ],
    "statusCodes": [
      { "code": "SUCCESS", "desc": "Success" },
      { "code": "SUCCESSFUL", "desc": "Success" },
      { "code": "COMPLETED", "desc": "Success" },
      { "code": "PAID", "desc": "Success" },
      { "code": "FAILED", "desc": "Failed" },
      { "code": "FAILURE", "desc": "Failed" },
      { "code": "DECLINED", "desc": "Declined" },
      { "code": "CANCELLED", "desc": "Cancelled" },
      { "code": "CANCELED", "desc": "Cancelled" },
      { "code": "EXPIRED", "desc": "Failed (expired)" }
    ]
  },
  "unlimit.nonseamless": {
    "title": "Unlimit Non-Seamless",
    "credentials": [
      "BASE_URL",
      "TERMINAL_CODE",
      "PASSWORD"
    ],
    "statusCodes": [
      { "code": "COMPLETED", "desc": "Success" },
      { "code": "AUTHORIZED", "desc": "Success" },
      { "code": "NEW", "desc": "Pending" },
      { "code": "IN_PROGRESS", "desc": "Pending" },
      { "code": "DECLINED", "desc": "Declined" },
      { "code": "CANCELLED", "desc": "Cancelled" },
      { "code": "TERMINATED", "desc": "Failed" },
      { "code": "VOIDED", "desc": "Failed" }
    ]
  },
  "unlimit.seamless": {
    "title": "Unlimit Seamless",
    "credentials": [
      "BASE_URL",
      "TERMINAL_CODE",
      "PASSWORD"
    ],
    "statusCodes": [
      { "code": "COMPLETED", "desc": "Success" },
      { "code": "AUTHORIZED", "desc": "Success" },
      { "code": "DECLINED", "desc": "Declined" },
      { "code": "CANCELLED", "desc": "Cancelled" },
      { "code": "TERMINATED", "desc": "Failed" },
      { "code": "VOIDED", "desc": "Failed" }
    ]
  },
  "vnpay.nonseamless": {
    "title": "VNPAY Non-Seamless",
    "credentials": [
      "BASE_URL",
      "TMN_CODE",
      "HASH_SECRET"
    ],
    "statusCodes": [
      { "code": "00", "desc": "Success" },
      { "code": "02", "desc": "Order already confirmed or invalid" },
      { "code": "04", "desc": "Invalid amount" },
      { "code": "05", "desc": "Transaction is being processed by VNPay" },
      { "code": "06", "desc": "Refund request already sent to the bank" },
      { "code": "07", "desc": "Transaction suspected of fraud" },
      { "code": "09", "desc": "Card/account not registered for internet banking" },
      { "code": "10", "desc": "Card/account authentication failed more than 3 times" },
      { "code": "11", "desc": "Payment session expired" },
      { "code": "12", "desc": "Card/account is locked" },
      { "code": "13", "desc": "Incorrect OTP entered" },
      { "code": "24", "desc": "Transaction cancelled by customer" },
      { "code": "51", "desc": "Insufficient account balance" },
      { "code": "65", "desc": "Account has exceeded its daily transaction limit" },
      { "code": "75", "desc": "Payment bank is under maintenance" },
      { "code": "79", "desc": "Incorrect payment password entered too many times" },
      { "code": "91", "desc": "Transaction not found at VNPay" },
      { "code": "94", "desc": "Duplicate request" },
      { "code": "97", "desc": "Invalid checksum" },
      { "code": "99", "desc": "Other error at VNPay" }
    ]
  },
  "vtcpay.nonseamless": {
    "title": "VTC Pay Non-Seamless",
    "credentials": [
      "BASE_URL",
      "WEBSITE_ID",
      "RECEIVER_ACCOUNT",
      "SECRET_KEY"
    ],
    "statusCodes": [
      { "code": "1", "desc": "Success" },
      { "code": "00", "desc": "Success" }
    ]
  },
  "worldpay.nonseamless": {
    "title": "Worldpay Non-Seamless",
    "credentials": [
      "ENTITY",
      "STATUS_URL",
      "REFUND_URL",
      "ORDER_URL",
      "USERNAME",
      "PASSWORD"
    ],
    "statusCodes": [
      { "code": "Authorized", "desc": "Success" },
      { "code": "Charged", "desc": "Success" },
      { "code": "Settled", "desc": "Success" },
      { "code": "SentForSettlement", "desc": "Pending" },
      { "code": "SentForRefund", "desc": "Refunded" },
      { "code": "Refunded", "desc": "Refunded" },
      { "code": "Refused", "desc": "Failed" },
      { "code": "Cancelled", "desc": "Cancelled" },
      { "code": "Expired", "desc": "Failed" },
      { "code": "Error", "desc": "Failed" }
    ]
  },
  "worldpay.seamless": {
    "title": "Worldpay Seamless",
    "credentials": [
      "ENTITY",
      "STATUS_URL",
      "REFUND_URL",
      "ORDER_URL",
      "USERNAME",
      "PASSWORD"
    ],
    "statusCodes": [
      { "code": "Authorized", "desc": "Success" },
      { "code": "authorized", "desc": "Success" },
      { "code": "Charged", "desc": "Success" },
      { "code": "Settled", "desc": "Success" },
      { "code": "SentForSettlement", "desc": "Pending" },
      { "code": "3dsDeviceDataRequired", "desc": "Pending" },
      { "code": "3dsChallenged", "desc": "Pending" },
      { "code": "SentForRefund", "desc": "Refunded" },
      { "code": "Refunded", "desc": "Refunded" },
      { "code": "Refused", "desc": "Failed" },
      { "code": "refused", "desc": "Failed" },
      { "code": "Cancelled", "desc": "Cancelled" },
      { "code": "Expired", "desc": "Failed" },
      { "code": "Error", "desc": "Failed" }
    ]
  },
  "zalopay.nonseamless": {
    "title": "ZaloPay Non-Seamless",
    "credentials": [
      "BASE_URL",
      "APP_ID",
      "KEY1",
      "KEY2"
    ],
    "statusCodes": [
      { "code": "1", "desc": "Success" },
      { "code": "2", "desc": "Failed" },
      { "code": "3", "desc": "Pending" }
    ]
  },
  "ziina.nonseamless": {
    "title": "Ziina Non-Seamless",
    "credentials": [
      "TEST_MODE",
      "BASE_URL",
      "API_KEY",
      "WEBHOOK_SECRET"
    ],
    "statusCodes": [
      { "code": "completed", "desc": "Success" },
      { "code": "paid", "desc": "Success" },
      { "code": "requires_payment_instrument", "desc": "Pending" },
      { "code": "pending", "desc": "Pending" },
      { "code": "failed", "desc": "Failed" },
      { "code": "cancelled", "desc": "Cancelled" },
      { "code": "canceled", "desc": "Cancelled" }
    ]
  },
  "affirm.seamless": {
    "title": "Affirm Seamless",
    "credentials": [
      "PUBLIC_API_KEY",
      "PRIVATE_API_KEY",
      "BASE_URL",
      "MERCHANT_NAME"
    ],
    "statusCodes": [
      { "code": "authorized", "desc": "AUTHORIZED" },
      { "code": "captured", "desc": "CAPTURED" },
      { "code": "canceled", "desc": "CANCELLED" },
      { "code": "cancelled", "desc": "CANCELLED" },
      { "code": "void", "desc": "CANCELLED" },
      { "code": "voided", "desc": "CANCELLED" },
      { "code": "cancel", "desc": "CANCELLED" },
      { "code": "declined", "desc": "FAILED" }
    ]
  },
  "affirm.nonseamless": {
    "title": "Affirm Non-Seamless",
    "credentials": [
      "PUBLIC_API_KEY",
      "PRIVATE_API_KEY",
      "BASE_URL",
      "MERCHANT_NAME"
    ],
    "statusCodes": [
      { "code": "authorized", "desc": "AUTHORIZED" },
      { "code": "captured", "desc": "CAPTURED" },
      { "code": "canceled", "desc": "CANCELLED" },
      { "code": "cancelled", "desc": "CANCELLED" },
      { "code": "void", "desc": "CANCELLED" },
      { "code": "voided", "desc": "CANCELLED" },
      { "code": "cancel", "desc": "CANCELLED" },
      { "code": "declined", "desc": "FAILED" }
    ]
  },
  "afterpay.seamless": {
    "title": "Afterpay Seamless",
    "credentials": [
      "MERCHANT_ID",
      "SECRET_KEY",
      "BASE_URL"
    ],
    "statusCodes": [
      { "code": "APPROVED", "desc": "SUCCESS" },
      { "code": "CAPTURED", "desc": "CAPTURED" },
      { "code": "SUCCESS", "desc": "SUCCESS" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "DECLINED", "desc": "FAILED" },
      { "code": "invalid_object", "desc": "FAILED" },
      { "code": "amount_error", "desc": "FAILED" }
    ]
  },
  "afterpay.nonseamless": {
    "title": "Afterpay Non-Seamless",
    "credentials": [
      "MERCHANT_ID",
      "SECRET_KEY",
      "BASE_URL"
    ],
    "statusCodes": [
      { "code": "APPROVED", "desc": "SUCCESS" },
      { "code": "CAPTURED", "desc": "CAPTURED" },
      { "code": "SUCCESS", "desc": "SUCCESS" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "DECLINED", "desc": "FAILED" },
      { "code": "invalid_object", "desc": "FAILED" },
      { "code": "amount_error", "desc": "FAILED" }
    ]
  },
  "alma.seamless": {
    "title": "Alma Seamless",
    "credentials": [
      "API_KEY",
      "BASE_URL",
      "INSTALLMENTS"
    ],
    "statusCodes": [
      { "code": "paid", "desc": "SUCCESS" },
      { "code": "in_progress", "desc": "PENDING" },
      { "code": "not_started", "desc": "PENDING" },
      { "code": "cancelled", "desc": "CANCELLED" },
      { "code": "canceled", "desc": "CANCELLED" },
      { "code": "expired", "desc": "CANCELLED" },
      { "code": "CANCEL", "desc": "CANCELLED" },
      { "code": "amount_too_low", "desc": "FAILED" },
      { "code": "amount_too_high", "desc": "FAILED" },
      { "code": "installments_count_invalid", "desc": "FAILED" },
      { "code": "invalid_data", "desc": "FAILED" },
      { "code": "invalid_field", "desc": "FAILED" },
      { "code": "missing_field", "desc": "FAILED" }
    ]
  },
  "alma.nonseamless": {
    "title": "Alma Non-Seamless",
    "credentials": [
      "API_KEY",
      "BASE_URL",
      "INSTALLMENTS"
    ],
    "statusCodes": [
      { "code": "paid", "desc": "SUCCESS" },
      { "code": "in_progress", "desc": "PENDING" },
      { "code": "not_started", "desc": "PENDING" },
      { "code": "cancelled", "desc": "CANCELLED" },
      { "code": "canceled", "desc": "CANCELLED" },
      { "code": "expired", "desc": "CANCELLED" },
      { "code": "CANCEL", "desc": "CANCELLED" },
      { "code": "amount_too_low", "desc": "FAILED" },
      { "code": "amount_too_high", "desc": "FAILED" },
      { "code": "installments_count_invalid", "desc": "FAILED" },
      { "code": "invalid_data", "desc": "FAILED" },
      { "code": "invalid_field", "desc": "FAILED" },
      { "code": "missing_field", "desc": "FAILED" }
    ]
  },
  "atome.seamless": {
    "title": "Atome Seamless",
    "credentials": [
      "API_KEY",
      "SECRET_KEY",
      "BASE_URL"
    ],
    "statusCodes": [
      { "code": "SUCCEEDED", "desc": "SUCCESS" },
      { "code": "PAID", "desc": "SUCCESS" },
      { "code": "PROCESSING", "desc": "PENDING" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "CANCELED", "desc": "CANCELLED" },
      { "code": "ABANDONED", "desc": "CANCELLED" },
      { "code": "EXPIRED", "desc": "CANCELLED" },
      { "code": "CANCEL", "desc": "CANCELLED" },
      { "code": "ABANDON", "desc": "CANCELLED" },
      { "code": "VALIDATION_ERROR", "desc": "FAILED" },
      { "code": "FAILED", "desc": "FAILED" }
    ]
  },
  "atome.nonseamless": {
    "title": "Atome Non-Seamless",
    "credentials": [
      "API_KEY",
      "SECRET_KEY",
      "BASE_URL"
    ],
    "statusCodes": [
      { "code": "SUCCEEDED", "desc": "SUCCESS" },
      { "code": "PAID", "desc": "SUCCESS" },
      { "code": "PROCESSING", "desc": "PENDING" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "CANCELED", "desc": "CANCELLED" },
      { "code": "ABANDONED", "desc": "CANCELLED" },
      { "code": "EXPIRED", "desc": "CANCELLED" },
      { "code": "CANCEL", "desc": "CANCELLED" },
      { "code": "ABANDON", "desc": "CANCELLED" },
      { "code": "VALIDATION_ERROR", "desc": "FAILED" },
      { "code": "FAILED", "desc": "FAILED" }
    ]
  },
  "billease.seamless": {
    "title": "BillEase Seamless",
    "credentials": [
      "API_TOKEN",
      "MERCHANT_ID",
      "BASE_URL"
    ],
    "statusCodes": [
      { "code": "PAID", "desc": "SUCCESS" },
      { "code": "APPROVED", "desc": "SUCCESS" },
      { "code": "COMPLETED", "desc": "SUCCESS" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "EXPIRED", "desc": "CANCELLED" },
      { "code": "CANCEL", "desc": "CANCELLED" },
      { "code": "DECLINED", "desc": "FAILED" },
      { "code": "VALIDATION_ERROR", "desc": "FAILED" },
      { "code": "BAD_REQUEST", "desc": "FAILED" },
      { "code": "INVALID_REQUEST", "desc": "FAILED" },
      { "code": "MISSING_FIELD", "desc": "FAILED" }
    ]
  },
  "billease.nonseamless": {
    "title": "BillEase Non-Seamless",
    "credentials": [
      "API_TOKEN",
      "MERCHANT_ID",
      "BASE_URL"
    ],
    "statusCodes": [
      { "code": "PAID", "desc": "SUCCESS" },
      { "code": "APPROVED", "desc": "SUCCESS" },
      { "code": "COMPLETED", "desc": "SUCCESS" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "EXPIRED", "desc": "CANCELLED" },
      { "code": "CANCEL", "desc": "CANCELLED" },
      { "code": "DECLINED", "desc": "FAILED" },
      { "code": "VALIDATION_ERROR", "desc": "FAILED" },
      { "code": "BAD_REQUEST", "desc": "FAILED" },
      { "code": "INVALID_REQUEST", "desc": "FAILED" },
      { "code": "MISSING_FIELD", "desc": "FAILED" }
    ]
  },
  "grabpaylater.seamless": {
    "title": "GrabPayLater Seamless",
    "credentials": [
      "PARTNER_SECRET",
      "ACCESS_TOKEN",
      "BASE_URL",
      "MERCHANT_ID",
      "PARTNER_ID"
    ],
    "statusCodes": [
      { "code": "SUCCESS", "desc": "SUCCESS" },
      { "code": "SETTLED", "desc": "SUCCESS" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "CANCELED", "desc": "CANCELLED" },
      { "code": "CANCEL", "desc": "CANCELLED" },
      { "code": "BACK", "desc": "CANCELLED" },
      { "code": "USER_CANCELLED", "desc": "CANCELLED" },
      { "code": "INVALID_ARGUMENT", "desc": "FAILED" },
      { "code": "INVALID_REQUEST", "desc": "FAILED" },
      { "code": "INVALID_SIGNATURE", "desc": "FAILED" },
      { "code": "VALIDATION_ERROR", "desc": "FAILED" },
      { "code": "UNAUTHORIZED", "desc": "FAILED" },
      { "code": "4000", "desc": "FAILED" },
      { "code": "4001", "desc": "FAILED" },
      { "code": "4003", "desc": "FAILED" }
    ]
  },
  "grabpaylater.nonseamless": {
    "title": "GrabPayLater Non-Seamless",
    "credentials": [
      "PARTNER_SECRET",
      "ACCESS_TOKEN",
      "BASE_URL",
      "MERCHANT_ID",
      "PARTNER_ID"
    ],
    "statusCodes": [
      { "code": "SUCCESS", "desc": "SUCCESS" },
      { "code": "SETTLED", "desc": "SUCCESS" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "CANCELED", "desc": "CANCELLED" },
      { "code": "CANCEL", "desc": "CANCELLED" },
      { "code": "BACK", "desc": "CANCELLED" },
      { "code": "USER_CANCELLED", "desc": "CANCELLED" },
      { "code": "INVALID_ARGUMENT", "desc": "FAILED" },
      { "code": "INVALID_REQUEST", "desc": "FAILED" },
      { "code": "INVALID_SIGNATURE", "desc": "FAILED" },
      { "code": "VALIDATION_ERROR", "desc": "FAILED" },
      { "code": "UNAUTHORIZED", "desc": "FAILED" },
      { "code": "4000", "desc": "FAILED" },
      { "code": "4001", "desc": "FAILED" },
      { "code": "4003", "desc": "FAILED" }
    ]
  },
  "kredivo.seamless": {
    "title": "Kredivo Seamless",
    "credentials": [
      "SERVER_KEY",
      "BASE_URL"
    ],
    "statusCodes": [
      { "code": "settlement", "desc": "SUCCESS" },
      { "code": "capture", "desc": "SUCCESS" },
      { "code": "paid", "desc": "SUCCESS" },
      { "code": "pending", "desc": "PENDING" },
      { "code": "cancel", "desc": "CANCELLED" },
      { "code": "deny", "desc": "FAILED" },
      { "code": "expire", "desc": "FAILED" },
      { "code": "400", "desc": "FAILED" },
      { "code": "401", "desc": "FAILED" },
      { "code": "402", "desc": "FAILED" },
      { "code": "VALIDATION_ERROR", "desc": "FAILED" },
      { "code": "SIGNATURE_MISMATCH", "desc": "FAILED" }
    ]
  },
  "kredivo.nonseamless": {
    "title": "Kredivo Non-Seamless",
    "credentials": [
      "SERVER_KEY",
      "BASE_URL"
    ],
    "statusCodes": [
      { "code": "settlement", "desc": "SUCCESS" },
      { "code": "capture", "desc": "SUCCESS" },
      { "code": "paid", "desc": "SUCCESS" },
      { "code": "pending", "desc": "PENDING" },
      { "code": "cancel", "desc": "CANCELLED" },
      { "code": "deny", "desc": "FAILED" },
      { "code": "expire", "desc": "FAILED" },
      { "code": "400", "desc": "FAILED" },
      { "code": "401", "desc": "FAILED" },
      { "code": "402", "desc": "FAILED" },
      { "code": "VALIDATION_ERROR", "desc": "FAILED" },
      { "code": "SIGNATURE_MISMATCH", "desc": "FAILED" }
    ]
  },
  "lipalater.seamless": {
    "title": "LipaLater Seamless",
    "credentials": [
      "API_KEY",
      "CLIENT_ID",
      "BASE_URL"
    ],
    "statusCodes": [
      { "code": "APPROVED", "desc": "SUCCESS" },
      { "code": "COMPLETED", "desc": "SUCCESS" },
      { "code": "PAID", "desc": "SUCCESS" },
      { "code": "DECLINED", "desc": "FAILED" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "REJECTED", "desc": "FAILED" },
      { "code": "CANCEL", "desc": "CANCELLED" }
    ]
  },
  "lipalater.nonseamless": {
    "title": "LipaLater Non-Seamless",
    "credentials": [
      "API_KEY",
      "CLIENT_ID",
      "BASE_URL"
    ],
    "statusCodes": [
      { "code": "APPROVED", "desc": "SUCCESS" },
      { "code": "COMPLETED", "desc": "SUCCESS" },
      { "code": "PAID", "desc": "SUCCESS" },
      { "code": "DECLINED", "desc": "FAILED" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "REJECTED", "desc": "FAILED" },
      { "code": "CANCEL", "desc": "CANCELLED" }
    ]
  },
  "pace.seamless": {
    "title": "Pace Seamless",
    "credentials": [
      "API_KEY",
      "CLIENT_ID",
      "BASE_URL"
    ],
    "statusCodes": [
      { "code": "APPROVED", "desc": "SUCCESS" },
      { "code": "COMPLETED", "desc": "SUCCESS" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "CANCEL", "desc": "CANCELLED" },
      { "code": "FAILURE", "desc": "FAILED" },
      { "code": "400", "desc": "FAILED" },
      { "code": "422", "desc": "FAILED" }
    ]
  },
  "pace.nonseamless": {
    "title": "Pace Non-Seamless",
    "credentials": [
      "API_KEY",
      "CLIENT_ID",
      "BASE_URL"
    ],
    "statusCodes": [
      { "code": "APPROVED", "desc": "SUCCESS" },
      { "code": "COMPLETED", "desc": "SUCCESS" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "CANCEL", "desc": "CANCELLED" },
      { "code": "FAILURE", "desc": "FAILED" },
      { "code": "400", "desc": "FAILED" },
      { "code": "422", "desc": "FAILED" }
    ]
  },
  "paidy.seamless": {
    "title": "Paidy Seamless",
    "credentials": [
      "SECRET_KEY",
      "BASE_URL",
      "STORE_NAME"
    ],
    "statusCodes": [
      { "code": "authorized", "desc": "AUTHORIZED" },
      { "code": "closed", "desc": "SUCCESS" },
      { "code": "active", "desc": "SUCCESS" },
      { "code": "cancelled", "desc": "CANCELLED" },
      { "code": "CANCEL", "desc": "CANCELLED" },
      { "code": "BACK", "desc": "CANCELLED" }
    ]
  },
  "paidy.nonseamless": {
    "title": "Paidy Non-Seamless",
    "credentials": [
      "SECRET_KEY",
      "BASE_URL",
      "STORE_NAME"
    ],
    "statusCodes": [
      { "code": "authorized", "desc": "AUTHORIZED" },
      { "code": "closed", "desc": "SUCCESS" },
      { "code": "active", "desc": "SUCCESS" },
      { "code": "cancelled", "desc": "CANCELLED" },
      { "code": "CANCEL", "desc": "CANCELLED" },
      { "code": "BACK", "desc": "CANCELLED" }
    ]
  },
  "paypo.seamless": {
    "title": "PayPo Seamless",
    "credentials": [
      "BASE_URL",
      "CLIENT_ID",
      "CLIENT_SECRET"
    ],
    "statusCodes": [
      { "code": "ACCEPTED", "desc": "SUCCESS" },
      { "code": "SETTLED", "desc": "SUCCESS" },
      { "code": "PAID", "desc": "SUCCESS" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "BACK", "desc": "CANCELLED" },
      { "code": "CANCEL", "desc": "CANCELLED" },
      { "code": "VALIDATION_ERROR", "desc": "FAILED" },
      { "code": "BAD_REQUEST", "desc": "FAILED" },
      { "code": "INVALID_REQUEST", "desc": "FAILED" },
      { "code": "MISSING_FIELD", "desc": "FAILED" },
      { "code": "REJECTED", "desc": "FAILED" }
    ]
  },
  "paypo.nonseamless": {
    "title": "PayPo Non-Seamless",
    "credentials": [
      "BASE_URL",
      "CLIENT_ID",
      "CLIENT_SECRET"
    ],
    "statusCodes": [
      { "code": "ACCEPTED", "desc": "SUCCESS" },
      { "code": "SETTLED", "desc": "SUCCESS" },
      { "code": "PAID", "desc": "SUCCESS" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "BACK", "desc": "CANCELLED" },
      { "code": "CANCEL", "desc": "CANCELLED" },
      { "code": "VALIDATION_ERROR", "desc": "FAILED" },
      { "code": "BAD_REQUEST", "desc": "FAILED" },
      { "code": "INVALID_REQUEST", "desc": "FAILED" },
      { "code": "MISSING_FIELD", "desc": "FAILED" },
      { "code": "REJECTED", "desc": "FAILED" }
    ]
  },
  "scalapay.seamless": {
    "title": "Scalapay Seamless",
    "credentials": [
      "API_KEY",
      "BASE_URL"
    ],
    "statusCodes": [
      { "code": "APPROVED", "desc": "SUCCESS" },
      { "code": "CAPTURED", "desc": "CAPTURED" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "invalid_object", "desc": "FAILED" },
      { "code": "amount_error", "desc": "FAILED" },
      { "code": "validation_error", "desc": "FAILED" },
      { "code": "DECLINED", "desc": "FAILED" }
    ]
  },
  "scalapay.nonseamless": {
    "title": "Scalapay Non-Seamless",
    "credentials": [
      "API_KEY",
      "BASE_URL"
    ],
    "statusCodes": [
      { "code": "APPROVED", "desc": "SUCCESS" },
      { "code": "CAPTURED", "desc": "CAPTURED" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "invalid_object", "desc": "FAILED" },
      { "code": "amount_error", "desc": "FAILED" },
      { "code": "validation_error", "desc": "FAILED" },
      { "code": "DECLINED", "desc": "FAILED" }
    ]
  },
  "sezzle.seamless": {
    "title": "Sezzle Seamless",
    "credentials": [
      "BASE_URL",
      "PUBLIC_KEY",
      "PRIVATE_KEY"
    ],
    "statusCodes": [
      { "code": "APPROVED", "desc": "SUCCESS" },
      { "code": "AUTHORIZED", "desc": "SUCCESS" },
      { "code": "CAPTURED", "desc": "CAPTURED" },
      { "code": "COMPLETED", "desc": "SUCCESS" },
      { "code": "order.issued", "desc": "SUCCESS" },
      { "code": "order.authorized", "desc": "SUCCESS" },
      { "code": "order.captured", "desc": "CAPTURED" },
      { "code": "order.completed", "desc": "SUCCESS" },
      { "code": "CANCEL", "desc": "CANCELLED" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "EXPIRED", "desc": "CANCELLED" },
      { "code": "bad_request", "desc": "FAILED" },
      { "code": "validation_error", "desc": "FAILED" },
      { "code": "invalid_field", "desc": "FAILED" },
      { "code": "missing_field", "desc": "FAILED" },
      { "code": "unprocessable_entity", "desc": "FAILED" }
    ]
  },
  "sezzle.nonseamless": {
    "title": "Sezzle Non-Seamless",
    "credentials": [
      "BASE_URL",
      "PUBLIC_KEY",
      "PRIVATE_KEY"
    ],
    "statusCodes": [
      { "code": "APPROVED", "desc": "SUCCESS" },
      { "code": "AUTHORIZED", "desc": "SUCCESS" },
      { "code": "CAPTURED", "desc": "CAPTURED" },
      { "code": "COMPLETED", "desc": "SUCCESS" },
      { "code": "order.issued", "desc": "SUCCESS" },
      { "code": "order.authorized", "desc": "SUCCESS" },
      { "code": "order.captured", "desc": "CAPTURED" },
      { "code": "order.completed", "desc": "SUCCESS" },
      { "code": "CANCEL", "desc": "CANCELLED" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "EXPIRED", "desc": "CANCELLED" },
      { "code": "bad_request", "desc": "FAILED" },
      { "code": "validation_error", "desc": "FAILED" },
      { "code": "invalid_field", "desc": "FAILED" },
      { "code": "missing_field", "desc": "FAILED" },
      { "code": "unprocessable_entity", "desc": "FAILED" }
    ]
  },
  "spaylater.seamless": {
    "title": "SPayLater Seamless",
    "credentials": [
      "PARTNER_ID",
      "SECRET_KEY",
      "BASE_URL",
      "MERCHANT_ID"
    ],
    "statusCodes": [
      { "code": "SUCCESS", "desc": "SUCCESS" },
      { "code": "PAID", "desc": "SUCCESS" },
      { "code": "COMPLETED", "desc": "SUCCESS" },
      { "code": "FAILED", "desc": "FAILED" },
      { "code": "EXPIRED", "desc": "FAILED" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "CANCEL", "desc": "CANCELLED" },
      { "code": "ABANDON", "desc": "CANCELLED" },
      { "code": "INVALID_REQUEST", "desc": "FAILED" },
      { "code": "INVALID_SIGNATURE", "desc": "FAILED" },
      { "code": "SIGNATURE_MISMATCH", "desc": "FAILED" },
      { "code": "VALIDATION_ERROR", "desc": "FAILED" },
      { "code": "MISSING_PARAMETER", "desc": "FAILED" }
    ]
  },
  "spaylater.nonseamless": {
    "title": "SPayLater Non-Seamless",
    "credentials": [
      "PARTNER_ID",
      "SECRET_KEY",
      "BASE_URL",
      "MERCHANT_ID"
    ],
    "statusCodes": [
      { "code": "SUCCESS", "desc": "SUCCESS" },
      { "code": "PAID", "desc": "SUCCESS" },
      { "code": "COMPLETED", "desc": "SUCCESS" },
      { "code": "FAILED", "desc": "FAILED" },
      { "code": "EXPIRED", "desc": "FAILED" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "CANCEL", "desc": "CANCELLED" },
      { "code": "ABANDON", "desc": "CANCELLED" },
      { "code": "INVALID_REQUEST", "desc": "FAILED" },
      { "code": "INVALID_SIGNATURE", "desc": "FAILED" },
      { "code": "SIGNATURE_MISMATCH", "desc": "FAILED" },
      { "code": "VALIDATION_ERROR", "desc": "FAILED" },
      { "code": "MISSING_PARAMETER", "desc": "FAILED" }
    ]
  },
  "tabby.seamless": {
    "title": "Tabby Seamless",
    "credentials": [
      "SECRET_KEY",
      "MERCHANT_CODE",
      "BASE_URL",
      "PUBLIC_KEY"
    ],
    "statusCodes": [
      { "code": "created", "desc": "PENDING" },
      { "code": "AUTHORIZED", "desc": "AUTHORIZED" },
      { "code": "CLOSED", "desc": "CAPTURED" },
      { "code": "rejected", "desc": "FAILED" },
      { "code": "REJECTED", "desc": "FAILED" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "CANCEL", "desc": "CANCELLED" },
      { "code": "not_available", "desc": "FAILED" },
      { "code": "order_amount_too_high", "desc": "FAILED" },
      { "code": "order_amount_too_low", "desc": "FAILED" },
      { "code": "invalid_request", "desc": "FAILED" },
      { "code": "validation_error", "desc": "FAILED" },
      { "code": "bad_request", "desc": "FAILED" },
      { "code": "not_found", "desc": "FAILED" }
    ]
  },
  "tabby.nonseamless": {
    "title": "Tabby Non-Seamless",
    "credentials": [
      "SECRET_KEY",
      "MERCHANT_CODE",
      "BASE_URL",
      "PUBLIC_KEY"
    ],
    "statusCodes": [
      { "code": "created", "desc": "PENDING" },
      { "code": "AUTHORIZED", "desc": "AUTHORIZED" },
      { "code": "CLOSED", "desc": "CAPTURED" },
      { "code": "rejected", "desc": "FAILED" },
      { "code": "REJECTED", "desc": "FAILED" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "CANCEL", "desc": "CANCELLED" },
      { "code": "not_available", "desc": "FAILED" },
      { "code": "order_amount_too_high", "desc": "FAILED" },
      { "code": "order_amount_too_low", "desc": "FAILED" },
      { "code": "invalid_request", "desc": "FAILED" },
      { "code": "validation_error", "desc": "FAILED" },
      { "code": "bad_request", "desc": "FAILED" },
      { "code": "not_found", "desc": "FAILED" }
    ]
  },
  "tamara.seamless": {
    "title": "Tamara Seamless",
    "credentials": [
      "API_TOKEN",
      "BASE_URL",
      "COUNTRY_CODE",
      "NOTIFICATION_TOKEN"
    ],
    "statusCodes": [
      { "code": "approved", "desc": "SUCCESS" },
      { "code": "authorised", "desc": "AUTHORIZED" },
      { "code": "fully_captured", "desc": "CAPTURED" },
      { "code": "order_approved", "desc": "SUCCESS" },
      { "code": "order_authorised", "desc": "AUTHORIZED" },
      { "code": "order_captured", "desc": "CAPTURED" },
      { "code": "canceled", "desc": "CANCELLED" },
      { "code": "cancelled", "desc": "CANCELLED" },
      { "code": "declined", "desc": "FAILED" }
    ]
  },
  "tamara.nonseamless": {
    "title": "Tamara Non-Seamless",
    "credentials": [
      "API_TOKEN",
      "BASE_URL",
      "COUNTRY_CODE",
      "NOTIFICATION_TOKEN"
    ],
    "statusCodes": [
      { "code": "approved", "desc": "SUCCESS" },
      { "code": "authorised", "desc": "AUTHORIZED" },
      { "code": "fully_captured", "desc": "CAPTURED" },
      { "code": "order_approved", "desc": "SUCCESS" },
      { "code": "order_authorised", "desc": "AUTHORIZED" },
      { "code": "order_captured", "desc": "CAPTURED" },
      { "code": "canceled", "desc": "CANCELLED" },
      { "code": "cancelled", "desc": "CANCELLED" },
      { "code": "declined", "desc": "FAILED" }
    ]
  },
  "valu.seamless": {
    "title": "valU Seamless",
    "credentials": [
      "ACCESS_TOKEN",
      "SECRET_KEY",
      "MERCHANT_ID",
      "BASE_URL"
    ],
    "statusCodes": [
      { "code": "PAID", "desc": "SUCCESS" },
      { "code": "APPROVED", "desc": "SUCCESS" },
      { "code": "COMPLETED", "desc": "SUCCESS" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "CANCEL", "desc": "CANCELLED" },
      { "code": "VALIDATION_ERROR", "desc": "FAILED" },
      { "code": "BAD_REQUEST", "desc": "FAILED" },
      { "code": "MISSING_FIELD", "desc": "FAILED" },
      { "code": "INVALID_SIGNATURE", "desc": "FAILED" },
      { "code": "SIGNATURE_ERROR", "desc": "FAILED" },
      { "code": "INVALID_SIGNATURE_ERROR", "desc": "FAILED" }
    ]
  },
  "valu.nonseamless": {
    "title": "valU Non-Seamless",
    "credentials": [
      "ACCESS_TOKEN",
      "SECRET_KEY",
      "MERCHANT_ID",
      "BASE_URL"
    ],
    "statusCodes": [
      { "code": "PAID", "desc": "SUCCESS" },
      { "code": "APPROVED", "desc": "SUCCESS" },
      { "code": "COMPLETED", "desc": "SUCCESS" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "CANCEL", "desc": "CANCELLED" },
      { "code": "VALIDATION_ERROR", "desc": "FAILED" },
      { "code": "BAD_REQUEST", "desc": "FAILED" },
      { "code": "MISSING_FIELD", "desc": "FAILED" },
      { "code": "INVALID_SIGNATURE", "desc": "FAILED" },
      { "code": "SIGNATURE_ERROR", "desc": "FAILED" },
      { "code": "INVALID_SIGNATURE_ERROR", "desc": "FAILED" }
    ]
  },
  "zip.seamless": {
    "title": "Zip Seamless",
    "credentials": [
      "API_KEY",
      "BASE_URL",
      "API_VERSION"
    ],
    "statusCodes": [
      { "code": "captured", "desc": "CAPTURED" },
      { "code": "authorised", "desc": "AUTHORIZED" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "CANCELED", "desc": "CANCELLED" },
      { "code": "CANCEL", "desc": "CANCELLED" },
      { "code": "DECLINED", "desc": "FAILED" },
      { "code": "DECLINE", "desc": "FAILED" },
      { "code": "invalid_request", "desc": "FAILED" },
      { "code": "validation_error", "desc": "FAILED" },
      { "code": "field_required", "desc": "FAILED" },
      { "code": "invalid_field_value", "desc": "FAILED" },
      { "code": "bad_request", "desc": "FAILED" }
    ]
  },
  "zip.nonseamless": {
    "title": "Zip Non-Seamless",
    "credentials": [
      "API_KEY",
      "BASE_URL",
      "API_VERSION"
    ],
    "statusCodes": [
      { "code": "captured", "desc": "CAPTURED" },
      { "code": "authorised", "desc": "AUTHORIZED" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "CANCELED", "desc": "CANCELLED" },
      { "code": "CANCEL", "desc": "CANCELLED" },
      { "code": "DECLINED", "desc": "FAILED" },
      { "code": "DECLINE", "desc": "FAILED" },
      { "code": "invalid_request", "desc": "FAILED" },
      { "code": "validation_error", "desc": "FAILED" },
      { "code": "field_required", "desc": "FAILED" },
      { "code": "invalid_field_value", "desc": "FAILED" },
      { "code": "bad_request", "desc": "FAILED" }
    ]
  },
  "payglocal.seamless": {
    "title": "PayGlocal Seamless",
    "credentials": [
      "API_KEY",
      "BASE_URL",
      "MERCHANT_ID",
      "MERCHANT_PRIVATE_KEY",
      "MERCHANT_PRIVATE_KEY_ID",
      "PAYGLOCAL_PUBLIC_CERT",
      "PAYGLOCAL_PUBLIC_CERT_KEY_ID"
    ],
    "statusCodes": [
      { "code": "SENT_FOR_CAPTURE", "desc": "CAPTURED" },
      { "code": "APPROVED", "desc": "SUCCESS" },
      { "code": "SENT_FOR_REFUND", "desc": "REFUNDED" },
      { "code": "REFUND_STARTED", "desc": "PENDING" },
      { "code": "INPROGRESS", "desc": "PENDING" },
      { "code": "ABANDONED", "desc": "FAILED" },
      { "code": "AUTHENTICATION_FAILED", "desc": "FAILED" },
      { "code": "AUTHENTICATION_TIMEOUT", "desc": "FAILED" },
      { "code": "CUSTOMER_CANCELLED", "desc": "CANCELLED" },
      { "code": "DECLINED", "desc": "FAILED" },
      { "code": "DENIED", "desc": "FAILED" },
      { "code": "EXPIRED", "desc": "FAILED" },
      { "code": "FAILED", "desc": "FAILED" },
      { "code": "GENERAL_DECLINE", "desc": "FAILED" },
      { "code": "ISSUER_DECLINE", "desc": "FAILED" },
      { "code": "REQUEST_ERROR", "desc": "FAILED" },
      { "code": "SYSTEM_ERROR", "desc": "FAILED" },
      { "code": "VOIDED", "desc": "FAILED" }
    ]
  },
  "tap.nonseamless": {
    "title": "Tap Non-Seamless",
    "credentials": [
      "BENEFIT_ID",
      "PUBLIC_KEY",
      "SECRET_KEY",
      "STATUS_URL",
      "URL"
    ],
    "statusCodes": [
      { "code": "CAPTURED", "desc": "SUCCESS" },
      { "code": "AUTHORIZED", "desc": "AUTHORIZED" },
      { "code": "INITIATED", "desc": "PENDING" },
      { "code": "IN_PROGRESS", "desc": "PENDING" },
      { "code": "FAILED", "desc": "FAILED" },
      { "code": "DECLINED", "desc": "FAILED" },
      { "code": "CANCELLED", "desc": "CANCELLED" },
      { "code": "REFUNDED", "desc": "REFUNDED" },
      { "code": "RESTRICTED", "desc": "REFUND_FAILED" },
      { "code": "REJECTED", "desc": "REFUND_FAILED" },
      { "code": "000", "desc": "SUCCESS" },
      { "code": "00", "desc": "SUCCESS" },
      { "code": "200", "desc": "PENDING" }
    ]
  },
  "razorpay.qr": {
    "title": "Razorpay QR",
    "credentials": [
      "MID",
      "PASSWORD"
    ],
    "statusCodes": [
      { "code": "captured", "desc": "Success" },
      { "code": "failed", "desc": "Failed" }
    ]
  },
}