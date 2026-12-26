const { z } = require('zod');
const { isValidIFSCCode, validateAccountNumberLength, isValidUPIId, accountNumberRegex, ifscRegex } = require('./payoutSchema');

const beneficiarySchema = z.object({
	beneficiaryRefId: z.string().optional(),
	type: z.string().optional().refine((v) => v === undefined || ['BANK', 'UPI'].includes(String(v).toUpperCase()), { message: "Invalid type. Allowed: 'UPI' or 'BANK'" }), // BANK or UPI
	// Make bank-specific fields optional so UPI-only payloads are accepted.
	beneficiary_account_no: z.string().optional(),
	ifsc: z.string().optional(),
	vpa: z.string().optional(),
	beneficiaryType: z.string().optional(), // O or W
	beneficiary_name: z.string().optional(),
	identifier: z.string().optional(),
	merchant_order_token: z.string().optional(),
}).superRefine((data, ctx) => {
	const isRef = !!data.beneficiaryRefId;
	const typ = (data.type || '').toString().toUpperCase();

	if (!isRef) {

		if (typ === 'UPI') {
			if (!data.vpa) return ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'vpa is required for UPI' });
			if (!isValidUPIId(data.vpa)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid vpa format' });

			// Require these fields for UPI requests (unless using beneficiaryRefId import path)
			if (!data.beneficiary_name || (typeof data.beneficiary_name === 'string' && data.beneficiary_name.trim() === '')) {
				ctx.addIssue({ path: ['beneficiary_name'], code: z.ZodIssueCode.custom, message: 'beneficiary_name is required for UPI' });
			}

			if (!data.identifier || (typeof data.identifier === 'string' && data.identifier.trim() === '')) {
				ctx.addIssue({ path: ['identifier'], code: z.ZodIssueCode.custom, message: 'identifier is required for UPI' });
			}

			if (!data.merchant_order_token || (typeof data.merchant_order_token === 'string' && data.merchant_order_token.trim() === '')) {
				ctx.addIssue({ path: ['merchant_order_token'], code: z.ZodIssueCode.custom, message: 'merchant_order_token is required for UPI' });
			}
		} else if (typ === 'BANK') {
			if (!data.beneficiary_account_no || !data.ifsc) return ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'beneficiary_account_no and ifsc are required for BANK' });
			// Basic numeric format validation (9-18 digits)
			if (!accountNumberRegex.test(data.beneficiary_account_no.toString().trim())) {
				ctx.addIssue({ path: ['beneficiary_account_no'], code: z.ZodIssueCode.custom, message: 'Invalid account number format. Must be 9-18 digits' });
			}
			// Length validation - must be exactly 11 characters
			if (data.ifsc.toString().trim().length !== 11) {
				ctx.addIssue({ path: ['ifsc'], code: z.ZodIssueCode.custom, message: 'IFSC code must be exactly 11 characters' });
			}
			// Format validation
			if (!ifscRegex.test(data.ifsc.toString().trim().toUpperCase())) {
				ctx.addIssue({ path: ['ifsc'], code: z.ZodIssueCode.custom, message: 'Invalid IFSC code format. Expected format: ICIC0123456 (4 alpha, 0, 6 alphanumeric)' });
			}
			// Bank code validation - must be from top recognized banks
			if (!isValidIFSCCode(data.ifsc)) {
				ctx.addIssue({ path: ['ifsc'], code: z.ZodIssueCode.custom, message: 'Invalid IFSC code.' });
			}
			const accRes = validateAccountNumberLength(data.beneficiary_account_no.toString().trim(), data.ifsc.toString().trim());
			if (!accRes.valid) ctx.addIssue({ code: z.ZodIssueCode.custom, message: accRes.message });
		} else {
			ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid type. Allowed: 'UPI' or 'BANK'" });
		}
	} else {
		// If ref provided, ensure at least one identifier exists
		if (!data.vpa && !(data.beneficiary_account_no && data.ifsc) && !typ) {
			ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Provide vpa or beneficiary_account_no+ifsc when using beneficiaryRefId' });
			return;
		}
		if (data.ifsc) {
			if (data.ifsc.toString().trim().length !== 11) {
				ctx.addIssue({ path: ['ifsc'], code: z.ZodIssueCode.custom, message: 'IFSC code must be exactly 11 characters' });
			}
			if (!ifscRegex.test(data.ifsc.toString().trim().toUpperCase())) {
				ctx.addIssue({ path: ['ifsc'], code: z.ZodIssueCode.custom, message: 'Invalid IFSC code format. Expected format: ICIC0123456 (4 alpha, 0, 6 alphanumeric)' });
			}
			if (!isValidIFSCCode(data.ifsc)) ctx.addIssue({ path: ['ifsc'], code: z.ZodIssueCode.custom, message: 'Invalid IFSC code.' });
		}
		if (data.beneficiary_account_no && data.ifsc) {
			// Basic numeric format validation (9-18 digits)
			const accRes = validateAccountNumberLength(data.beneficiary_account_no.toString().trim(), data.ifsc.toString().trim());
			if (!accRes.valid) ctx.addIssue({ code: z.ZodIssueCode.custom, message: accRes.message });
		}
		if (data.vpa && !isValidUPIId(data.vpa)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid vpa format' });
	}

	if (data.beneficiaryType) {
		const v = data.beneficiaryType.toString().toUpperCase();
		if (v !== 'O' && v !== 'W') ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid beneficiaryType. Allowed: 'O' or 'W'" });
	}
});

module.exports = { beneficiarySchema };
