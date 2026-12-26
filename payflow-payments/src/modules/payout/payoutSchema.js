const { z } = require('zod');

const dateTimeRegex = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const urlRegex =
	/^https?:\/\/(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,4}(?::\d{1,5})?(?:[/?#].*)?$/;
const upiRegex = /^[\w.-]+@[\w.-]+$/;
const ifscRegex = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const accountNumberRegex = /^\d{9,18}$/;

// Top 15 Indian Bank IFSC prefixes (first 4 characters)
const validIndianBankCodes = [
	'SBIN', // State Bank of India
	'HDFC', // HDFC Bank
	'ICIC', // ICICI Bank
	'UTIB', // Axis Bank
	'KKBK', // Kotak Mahindra Bank
	'PUNB', // Punjab National Bank
	'BARB', // Bank of Baroda
	'INDB', // IndusInd Bank
	'YESB', // Yes Bank
	'IDFB', // IDFC First Bank
	'BKID', // Bank of India
	'CNRB', // Canara Bank
	'UBIN', // Union Bank of India
	'FDRL', // Federal Bank
	'IBKL', // IDBI Bank
];

// Bank-specific account number length requirements
const bankAccountLengthConfig = {
	SBIN: { min: 11, max: 17 }, // State Bank of India
	HDFC: { min: 12, max: 14 }, // HDFC Bank
	ICIC: { min: 12, max: 12 }, // ICICI Bank
	UTIB: { min: 15, max: 18 }, // Axis Bank
	KKBK: { min: 10, max: 16 }, // Kotak Mahindra Bank
	PUNB: { min: 13, max: 16 }, // Punjab National Bank
	BARB: { min: 14, max: 14 }, // Bank of Baroda
	INDB: { min: 15, max: 16 }, // IndusInd Bank
	YESB: { min: 15, max: 16 }, // Yes Bank
	IDFB: { min: 11, max: 16 }, // IDFC First Bank
	BKID: { min: 15, max: 15 }, // Bank of India
	CNRB: { min: 13, max: 16 }, // Canara Bank
	UBIN: { min: 11, max: 16 }, // Union Bank of India
	FDRL: { min: 13, max: 16 }, // Federal Bank
	IBKL: { min: 13, max: 16 }, // IDBI Bank
};

/**
 * Validates account number length based on bank-specific requirements
 * @param {string} accountNumber - The account number to validate
 * @param {string} ifscCode - The IFSC code to extract bank code from
 * @returns {object} - { valid: boolean, message: string, bankCode: string }
 */
const validateAccountNumberLength = (accountNumber, ifscCode) => {
	if (!accountNumber || !ifscCode) {
		return { valid: false, message: 'Account number and IFSC code are required', bankCode: null };
	}

	// Extract bank code from IFSC (first 4 characters)
	const bankCode = ifscCode.substring(0, 4).toUpperCase();

	// Check if we have specific configuration for this bank
	const lengthConfig = bankAccountLengthConfig[bankCode];

	if (!lengthConfig) {
		// If bank not in our config, use generic validation (9-18 digits)
		if (accountNumber.length < 9 || accountNumber.length > 18) {
			return {
				valid: false,
				message: `Account number must be between 9 and 18 digits for ${bankCode}`,
				bankCode,
			};
		}
		return { valid: true, message: '', bankCode };
	}

	// Validate against bank-specific length requirements
	if (accountNumber.length < lengthConfig.min || accountNumber.length > lengthConfig.max) {
		const lengthMessage =
			lengthConfig.min === lengthConfig.max
				? `exactly ${lengthConfig.min} digits`
				: `between ${lengthConfig.min} and ${lengthConfig.max} digits`;
		return {
			valid: false,
			message: `Account number must be ${lengthMessage} for ${bankCode}`,
			bankCode,
		};
	}

	return { valid: true, message: '', bankCode };
};

/**
 * Validates IFSC code format and checks if it belongs to a recognized Indian bank
 * @param {string} ifscCode - The IFSC code to validate
 * @returns {boolean} - True if valid IFSC code with recognized bank
 */
const isValidIFSCCode = (ifscCode) => {
	if (!ifscCode || typeof ifscCode !== 'string') return false;

	// Must be exactly 11 characters
	if (ifscCode.length !== 11) return false;

	// Basic format check: 4 letters + 0 + 6 alphanumeric
	if (!ifscRegex.test(ifscCode.toUpperCase())) return false;

	// Extract bank code (first 4 characters)
	const bankCode = ifscCode.substring(0, 4).toUpperCase();

	// Check if bank code is in the list of top 15 Indian banks
	return validIndianBankCodes.includes(bankCode);
};

/**
 * Generic UPI ID validation
 * Validates UPI ID format and ensures it follows standard patterns
 * @param {string} upiId - The UPI ID to validate
 * @returns {boolean} - True if valid UPI ID format
 */
const isValidUPIId = (upiId) => {
	if (!upiId || typeof upiId !== 'string') return false;

	// Basic format check: username@handle
	const parts = upiId.split('@');
	if (parts.length !== 2) return false;

	const [username, handle] = parts;

	// Username validation
	// - Must be 3-50 characters
	// - Only alphanumeric, dots, hyphens, underscores
	if (!username || username.length < 3 || username.length > 50) return false;
	if (!/^[a-zA-Z0-9._-]+$/.test(username)) return false;

	// Handle validation
	// - Must be 2-20 characters
	// - Only lowercase letters (bank codes are typically lowercase)
	// - Can't be purely numeric or contain special characters beyond allowed
	if (!handle || handle.length < 2 || handle.length > 20) return false;
	if (!/^[a-z0-9]+$/.test(handle.toLowerCase())) return false;

	// Reject handles that look random (no vowels - likely gibberish)
	// Most legitimate bank handles contain at least one vowel
	const lowerHandle = handle.toLowerCase();
	const hasVowel = /[aeiou]/.test(lowerHandle);
	if (!hasVowel && lowerHandle.length > 3) return false;

	// Reject purely numeric handles
	if (/^\d+$/.test(handle)) return false;

	return true;
};

let createIntentSchema;

createIntentSchema = z
	.object({
		curr_code: z.string().nonempty(),
		amount: z.union([z.string(), z.number()]).refine(
			(val) => {
				const strVal = String(val);
				// Only allow integers (no decimals)
				return /^\d+$/.test(strVal);
			},
			{ message: 'Invalid Request, Amount should be in integer' }
		),
		merchant_order_token: z.string().nonempty(),
		cust_email: z.string(),
		cust_mobile: z
			.string()
			.regex(/^\+?(?:\d{5,15}|\d{1,4}(?:-\s?|\s)\d{5,15})$/, { message: 'Invalid mobile number format' }),
		cust_first_name: z.string().nonempty(),
		cust_last_name: z.string().nonempty(),
		ord_title: z.string().optional().nullable(),
		success_url: z.string().nonempty(),
		fail_url: z.string().nonempty(),
		pg_cancel_url: z.string().nonempty(),
		api_key: z.string().nonempty(),
		additional_info: z.any().optional(),
		transferDetails: z
			.object({
				type: z.string().nonempty(),
				mode: z.string().nonempty(),
				remarks: z.string().optional(),
				bene_name: z.string().optional(),
				ifsc_code: z.string().optional(),
				account_number: z.string().optional(),
				narration2: z.string().optional(),
				bid: z.string().optional(),
				payee_va: z.string().optional(),
				payer_va: z.string().optional(),
			})
			.optional(),
	})
	.passthrough()
	.superRefine((val, ctx) => {
		//NOSONAR
		// Safe, linear-time email regex (no nested quantifiers)
		const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/; //NOSONAR
		// Amount validation - check if amount is zero
		if (val.amount) {
			const parsedAmount = parseFloat(val.amount);
			if (parsedAmount === 0) {
				ctx.addIssue({
					path: ['amount'],
					code: z.ZodIssueCode.custom,
					message: 'Amount cannot be zero',
				});
			}
			if (parsedAmount < 0) {
				ctx.addIssue({
					path: ['amount'],
					code: z.ZodIssueCode.custom,
					message: 'Amount cannot be negative',
				});
			}
		}

		// Email validation logic based on EmailValidator in additional_info
		if (val.additional_info?.EmailValidator === 'V1') {
			// When EmailValidator is 'V1', email cannot be completely empty
			// It should either contain only spaces OR be a valid email
			if (!val.cust_email) {
				//NOSONAR
				ctx.addIssue({
					//NOSONAR
					path: ['cust_email'],
					code: z.ZodIssueCode.custom,
					message: 'Email cannot be empty when EmailValidator is V1. Provide either spaces or a valid email.',
				});
			} else if (val.cust_email.length === 0) {
				//NOSONAR
				ctx.addIssue({
					path: ['cust_email'],
					code: z.ZodIssueCode.custom,
					message: 'Email cannot be empty when EmailValidator is V1. Provide either spaces or a valid email.',
				});
			} else {
				//NOSONAR
				// Check if email contains only spaces
				const hasNonSpaceChars = val.cust_email.trim().length > 0;

				if (hasNonSpaceChars) {
					// If it has non-space characters, it must be a valid email
					if (!emailRegex.test(val.cust_email)) {
						ctx.addIssue({
							path: ['cust_email'],
							code: z.ZodIssueCode.custom,
							message: 'Invalid email format',
						});
					}
				}
				// If it's only spaces, that's allowed and no validation error
			}
		} else {
			//NOSONAR
			// When EmailValidator is not 'V1' or not provided, email is required and must be valid
			if (!val.cust_email || val.cust_email.trim() === '') {
				//NOSONAR
				ctx.addIssue({
					path: ['cust_email'],
					code: z.ZodIssueCode.custom,
					message: 'Email is required',
				});
			} else {
				if (!emailRegex.test(val.cust_email)) {
					//NOSONAR
					ctx.addIssue({
						path: ['cust_email'],
						code: z.ZodIssueCode.custom,
						message: 'Invalid email format',
					});
				}
			}
		}

		if (val.recurring) {
			if (!val.recurring_date) {
				ctx.addIssue({
					path: ['recurring_date'],
					code: z.ZodIssueCode.custom,
					message: 'recurring_date is required when recurring is true',
				});
			} else if (!dateTimeRegex.test(val.recurring_date)) {
				ctx.addIssue({
					path: ['recurring_date'],
					code: z.ZodIssueCode.custom,
					message: 'recurring_date must be in format YYYY-MM-DD HH:mm:ss',
				});
			}
		}

		// Custom validation for cust_mobile: must be at least 5 digits (after removing non-digits)
		const digits = (val.cust_mobile || '').replace(/\D/g, '');
		if (digits.length < 5) {
			ctx.addIssue({
				path: ['cust_mobile'],
				code: z.ZodIssueCode.custom,
				message: 'Mobile number must have at least 5 digits',
			});
		}

		// Validation for module.minimum_amount_eligible - cannot be negative
		if (
			val.additional_info?.module?.minimum_amount_eligible !== undefined &&
			val.additional_info.module.minimum_amount_eligible !== null
		) {
			const minAmount = parseFloat(val.additional_info.module.minimum_amount_eligible);
			if (minAmount < 0) {
				ctx.addIssue({
					path: ['additional_info', 'module', 'minimum_amount_eligible'],
					code: z.ZodIssueCode.custom,
					message: 'minimum_amount_eligible cannot be negative',
				});
			}
		}

		// Validation for is_point_conversion
		if (val.additional_info?.is_point_conversion === true) {
			// Check for cust_id
			if (!val.additional_info.cust_id) {
				ctx.addIssue({
					path: ['additional_info', 'cust_id'],
					code: z.ZodIssueCode.custom,
					message: 'cust_id is required when is_point_conversion is true',
				});
			}

			// Check for point_conversion_details
			if (!val.additional_info.point_conversion_details) {
				ctx.addIssue({
					path: ['additional_info', 'point_conversion_details'],
					code: z.ZodIssueCode.custom,
					message: 'point_conversion_details is required when is_point_conversion is true',
				});
			} else {
				// Check for source
				if (!val.additional_info.point_conversion_details.source) {
					ctx.addIssue({
						path: ['additional_info', 'point_conversion_details', 'source'],
						code: z.ZodIssueCode.custom,
						message: 'source is required in point_conversion_details when is_point_conversion is true',
					});
				} else {
					// Check for source.name
					if (!val.additional_info.point_conversion_details.source.name) {
						ctx.addIssue({
							path: ['additional_info', 'point_conversion_details', 'source', 'name'],
							code: z.ZodIssueCode.custom,
							message: 'name is required in source when is_point_conversion is true',
						});
					}
					// Check for source.type
					if (!val.additional_info.point_conversion_details.source.type) {
						ctx.addIssue({
							path: ['additional_info', 'point_conversion_details', 'source', 'type'],
							code: z.ZodIssueCode.custom,
							message: 'type is required in source when is_point_conversion is true',
						});
					} else if (val.additional_info.point_conversion_details.source.type !== 'points') {
						ctx.addIssue({
							path: ['additional_info', 'point_conversion_details', 'source', 'type'],
							code: z.ZodIssueCode.custom,
							message: 'type in source must be "points"',
						});
					}

					// Validation for minimum_points_required - cannot be negative
					if (
						val.additional_info.point_conversion_details.source.minimum_points_required !== undefined &&
						val.additional_info.point_conversion_details.source.minimum_points_required !== null
					) {
						const minPoints = parseFloat(val.additional_info.point_conversion_details.source.minimum_points_required);
						if (minPoints < 0) {
							ctx.addIssue({
								path: ['additional_info', 'point_conversion_details', 'source', 'minimum_points_required'],
								code: z.ZodIssueCode.custom,
								message: 'minimum_points_required cannot be negative',
							});
						}
					}

					// Validation for maximum_points_allowed - cannot be negative
					if (
						val.additional_info.point_conversion_details.source.maximum_points_allowed !== undefined &&
						val.additional_info.point_conversion_details.source.maximum_points_allowed !== null
					) {
						const maxPoints = parseFloat(val.additional_info.point_conversion_details.source.maximum_points_allowed);
						if (maxPoints < 0) {
							ctx.addIssue({
								path: ['additional_info', 'point_conversion_details', 'source', 'maximum_points_allowed'],
								code: z.ZodIssueCode.custom,
								message: 'maximum_points_allowed cannot be negative',
							});
						}
					}

					// Validation for incrementStep - cannot be negative
					if (
						val.additional_info.point_conversion_details.source.incrementStep !== undefined &&
						val.additional_info.point_conversion_details.source.incrementStep !== null
					) {
						const incrementStep = parseFloat(val.additional_info.point_conversion_details.source.incrementStep);
						if (incrementStep < 0) {
							ctx.addIssue({
								path: ['additional_info', 'point_conversion_details', 'source', 'incrementStep'],
								code: z.ZodIssueCode.custom,
								message: 'incrementStep cannot be negative',
							});
						}
					}
				}

				// Check for destination
				if (!val.additional_info.point_conversion_details.destination) {
					ctx.addIssue({
						path: ['additional_info', 'point_conversion_details', 'destination'],
						code: z.ZodIssueCode.custom,
						message: 'destination is required in point_conversion_details when is_point_conversion is true',
					});
				} else {
					// Check for destination.conversion_ratio
					if (
						val.additional_info.point_conversion_details.destination.conversion_ratio === undefined ||
						val.additional_info.point_conversion_details.destination.conversion_ratio === null
					) {
						ctx.addIssue({
							path: ['additional_info', 'point_conversion_details', 'destination', 'conversion_ratio'],
							code: z.ZodIssueCode.custom,
							message: 'conversion_ratio is required in destination when is_point_conversion is true',
						});
					} else {
						// Validation for conversion_ratio - cannot be negative
						const conversionRatio = parseFloat(
							val.additional_info.point_conversion_details.destination.conversion_ratio
						);
						if (conversionRatio < 0) {
							ctx.addIssue({
								path: ['additional_info', 'point_conversion_details', 'destination', 'conversion_ratio'],
								code: z.ZodIssueCode.custom,
								message: 'conversion_ratio cannot be negative',
							});
						}
					}
					// Check for destination.name
					if (!val.additional_info.point_conversion_details.destination.name) {
						ctx.addIssue({
							path: ['additional_info', 'point_conversion_details', 'destination', 'name'],
							code: z.ZodIssueCode.custom,
							message: 'name is required in destination when is_point_conversion is true',
						});
					}
					// Check for destination.type
					if (!val.additional_info.point_conversion_details.destination.type) {
						ctx.addIssue({
							path: ['additional_info', 'point_conversion_details', 'destination', 'type'],
							code: z.ZodIssueCode.custom,
							message: 'type is required in destination when is_point_conversion is true',
						});
					} else if (
						val.additional_info.point_conversion_details.destination.type !== 'points' &&
						val.additional_info.point_conversion_details.destination.type !== 'cash'
					) {
						ctx.addIssue({
							path: ['additional_info', 'point_conversion_details', 'destination', 'type'],
							code: z.ZodIssueCode.custom,
							message: 'type in destination must be either "points" or "cash"',
						});
					}
				}
			}
		}

		// ========== transferDetails validation ==========
		if (val.transferDetails) {
			const td = val.transferDetails;

			// Validate type is required and allowed (only BANK or UPI)
			if (!td.type || td.type.trim() === '') {
				ctx.addIssue({
					path: ['transferDetails', 'type'],
					code: z.ZodIssueCode.custom,
					message: 'type is required in transferDetails',
				});
			} else {
				const typeUpper = String(td.type).toUpperCase();
				if (typeUpper !== 'BANK' && typeUpper !== 'UPI') {
					ctx.addIssue({
						path: ['transferDetails', 'type'],
						code: z.ZodIssueCode.custom,
						message: 'type must be either BANK or UPI',
					});
				}
			}

			// Validate mode is required and consistent with type
			if (td.type && td.type.trim() !== '') {
				const typeUpper = String(td.type).toUpperCase();
				const modeUpper = String(td.mode).toUpperCase();
				if (typeUpper === 'BANK') {
					// Allowed modes for BANK
					if (!['NEFT', 'IMPS', 'RTGS'].includes(modeUpper)) {
						ctx.addIssue({
							path: ['transferDetails', 'mode'],
							code: z.ZodIssueCode.custom,
							message: 'For type BANK, mode must be one of: NEFT, IMPS, RTGS',
						});
					}
				} else if (typeUpper === 'UPI') {
					if (modeUpper !== 'UPI') {
						ctx.addIssue({
							path: ['transferDetails', 'mode'],
							code: z.ZodIssueCode.custom,
							message: 'For type UPI, mode must be UPI',
						});
					}
				}
			}

			// Validation branching for transferDetails based on provided type/mode
			if (td.type && td.mode) {
				const hasBeneficiaryRefId = td.bid && td.bid.trim() !== '';
				const mode = td.mode.toUpperCase();

				// If bid is NOT provided, fields are mandatory based on mode
				if (!hasBeneficiaryRefId) {
					// UPI mode: bene_name, payee_va, and payer_va are mandatory
					if (mode === 'UPI') {
						if (!td.bene_name || td.bene_name.trim() === '') {
							ctx.addIssue({
								path: ['transferDetails', 'bene_name'],
								code: z.ZodIssueCode.custom,
								message: 'beneficiary_name is required when bid is not provided for UPI transfers',
							});
						}

						if (!td.payee_va || td.payee_va.trim() === '') {
							ctx.addIssue({
								path: ['transferDetails', 'payee_va'],
								code: z.ZodIssueCode.custom,
								message: 'payee_va is required when bid is not provided for UPI transfers',
							});
						}
					}
					if (mode === 'UPI') {
						if (!td.payer_va || td.payer_va.trim() === '') {
							ctx.addIssue({
								path: ['transferDetails', 'payer_va'],
								code: z.ZodIssueCode.custom,
								message: 'payer_va is required',
							});
						}
					}

					if (['NEFT', 'IMPS', 'RTGS'].includes(mode)) {
						if (!td.bene_name || td.bene_name.trim() === '') {
							ctx.addIssue({
								path: ['transferDetails', 'bene_name'],
								code: z.ZodIssueCode.custom,
								message: `beneficiary_name is required when bid is not provided for ${mode} transfers`,
							});
						}

						if (!td.account_number || td.account_number.trim() === '') {
							ctx.addIssue({
								path: ['transferDetails', 'account_number'],
								code: z.ZodIssueCode.custom,
								message: `account_number is required when bid is not provided for ${mode} transfers`,
							});
						}

						if (!td.ifsc_code || td.ifsc_code.trim() === '') {
							ctx.addIssue({
								path: ['transferDetails', 'ifsc_code'],
								code: z.ZodIssueCode.custom,
								message: `ifsc_code is required when bid is not provided for ${mode} transfers`,
							});
						}
					}
				}
			}

			// Format validation for fields if they are provided
			// UPI validation for payee_va
			if (td.payee_va && td.payee_va.trim() !== '') {
				if (!isValidUPIId(td.payee_va)) {
					ctx.addIssue({
						path: ['transferDetails', 'payee_va'],
						code: z.ZodIssueCode.custom,
						message:
							'Invalid UPI ID for payee_va. Must be a valid UPI ID with recognized bank handle (e.g., user@icici, user@paytm)',
					});
				}
			}

			// UPI validation for payer_va
			if (td.payer_va && td.payer_va.trim() !== '') {
				if (!isValidUPIId(td.payer_va)) {
					ctx.addIssue({
						path: ['transferDetails', 'payer_va'],
						code: z.ZodIssueCode.custom,
						message:
							'Invalid UPI ID for payer_va. Must be a valid UPI ID with recognized bank handle (e.g., user@icici, user@paytm)',
					});
				}
			}

			// IFSC validation (for BANK type only)
			if (td.ifsc_code && td.ifsc_code.trim() !== '') {
				const typeUpper = td.type ? String(td.type).toUpperCase() : '';
				if (typeUpper === 'BANK') {
					// Length validation - must be exactly 11 characters
					if (td.ifsc_code.length !== 11) {
						ctx.addIssue({
							path: ['transferDetails', 'ifsc_code'],
							code: z.ZodIssueCode.custom,
							message: 'IFSC code must be exactly 11 characters',
						});
					}
					// Format validation
					if (!ifscRegex.test(td.ifsc_code.toUpperCase())) {
						ctx.addIssue({
							path: ['transferDetails', 'ifsc_code'],
							code: z.ZodIssueCode.custom,
							message: 'Invalid IFSC code format. Expected format: ICIC0123456 (4 alpha, 0, 6 alphanumeric)',
						});
					}
					// Bank code validation - must be from top 15 Indian banks
					if (!isValidIFSCCode(td.ifsc_code)) {
						ctx.addIssue({
							path: ['transferDetails', 'ifsc_code'],
							code: z.ZodIssueCode.custom,
							message: 'Invalid IFSC code.',
						});
					}
				}
			}

			// Account number validation (for BANK type only)
			if (td.account_number && td.account_number.trim() !== '') {
				const typeUpper = td.type ? String(td.type).toUpperCase() : '';
				if (typeUpper === 'BANK') {
					// Basic format check - must be numeric
					if (!accountNumberRegex.test(td.account_number)) {
						ctx.addIssue({
							path: ['transferDetails', 'account_number'],
							code: z.ZodIssueCode.custom,
							message: 'Invalid account number format. Must be 9-18 digits',
						});
					}

					// Bank-specific length validation (if IFSC code is provided)
					if (td.ifsc_code && td.ifsc_code.trim() !== '') {
						const lengthValidation = validateAccountNumberLength(td.account_number, td.ifsc_code);
						if (!lengthValidation.valid) {
							ctx.addIssue({
								path: ['transferDetails', 'account_number'],
								code: z.ZodIssueCode.custom,
								message: lengthValidation.message,
							});
						}
					}
				}
			}
			// console.log('transferDetails after validation:', td);
			if (td.bid.length > 50) {
				ctx.addIssue({
					path: ['transferDetails', 'bid'],
					code: z.ZodIssueCode.custom,
					message: 'beneficiary id must not exceed 50 characters',
				});
			}

			// bene_name length validation
			if (td.bene_name && td.bene_name.trim() !== '') {
				if (td.bene_name.length < 1 || td.bene_name.length > 100) {
					ctx.addIssue({
						path: ['transferDetails', 'bene_name'],
						code: z.ZodIssueCode.custom,
						message: 'beneficiary_name must be between 1 and 100 characters',
					});
				}
			}

			// payee_va length validation
			if (td.payee_va && td.payee_va.trim() !== '') {
				if (td.payee_va.length < 3 || td.payee_va.length > 100) {
					ctx.addIssue({
						path: ['transferDetails', 'payee_va'],
						code: z.ZodIssueCode.custom,
						message: 'payee_va must be between 3 and 100 characters',
					});
				}
			}

			// payer_va length validation
			if (td.payer_va && td.payer_va.trim() !== '') {
				if (td.payer_va.length < 3 || td.payer_va.length > 100) {
					ctx.addIssue({
						path: ['transferDetails', 'payer_va'],
						code: z.ZodIssueCode.custom,
						message: 'payer_va must be between 3 and 100 characters',
					});
				}
			}

			// bank_name length validation (for BANK type)
			if (td.bank_name && td.bank_name.trim() !== '') {
				const typeUpper = td.type ? String(td.type).toUpperCase() : '';
				if (typeUpper === 'BANK') {
					if (td.bank_name.length < 2 || td.bank_name.length > 100) {
						ctx.addIssue({
							path: ['transferDetails', 'bank_name'],
							code: z.ZodIssueCode.custom,
							message: 'bank_name must be between 2 and 100 characters',
						});
					}
				}
			}

			// Remarks validation (optional) - cannot be empty string and max length
			if (td.remarks !== undefined && td.remarks !== null) {
				const remarksTrimmed = String(td.remarks).trim();
				if (remarksTrimmed.length > 250) {
					ctx.addIssue({
						path: ['transferDetails', 'remarks'],
						code: z.ZodIssueCode.custom,
						message: 'remarks must not exceed 250 characters',
					});
				}
			}
		}
	});

module.exports = {
	createIntentSchema,
	isValidIFSCCode,
	validateAccountNumberLength,
	isValidUPIId,
	accountNumberRegex,
	ifscRegex,
};
