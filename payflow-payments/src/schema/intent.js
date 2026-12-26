const { z } = require('zod');

const dateTimeRegex = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const urlRegex =
	/^https?:\/\/(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,4}(?::\d{1,5})?(?:[/?#].*)?$/;

const merchantOrderTokenRegex = /^[A-Za-z0-9._:/-]+$/;
const MERCHANT_ORDER_TOKEN_MAX_LENGTH = 50;

const merchantOrderTokenError = 'Invalid merchant_order_token format';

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
		desc: z.string().optional().nullable(),
		merchant_order_token: z
			.string({ message: merchantOrderTokenError })
			.refine(
				(val) => val.length > 0 && val.length <= MERCHANT_ORDER_TOKEN_MAX_LENGTH && merchantOrderTokenRegex.test(val),
				{ message: merchantOrderTokenError }
			),
		customer_email: z.string(),
		customer_mobile: z
			.string()
			.regex(/^\+?(?:\d{5,15}|\d{1,4}(?:-\s?|\s)\d{5,15})$/, { message: 'Invalid mobile number format' }),
		customer_first_name: z.string().nonempty(),
		// .regex(/^[a-zA-Z\s\-'._]+$/, {
		// 	message:
		// 		"customer_first_name can only contain letters, spaces, hyphens (-), apostrophes ('), periods (.), and underscores (_)",
		// }),
		customer_last_name: z.string().nonempty(),
		// .regex(/^[a-zA-Z\s\-'._]+$/, {
		// 	message:
		// 		"customer_last_name can only contain letters, spaces, hyphens (-), apostrophes ('), periods (.), and underscores (_)",
		// }),
		ord_title: z.string().optional().nullable(),
		ord_image: z.string().optional().nullable(),
		success_url: z.string().nonempty(),
		fail_url: z.string().nonempty(),
		pg_cancel_url: z.string().nonempty(),
		api_key: z.string().nonempty(),
		recurring: z.boolean().optional(),
		recurring_date: z.string().optional(),
		// Saved-card token: cust_id, card_token and payflow_id go straight into a DB lookup, so they
		// must be plain strings. An object like { "$ne": null } would otherwise match any saved card.
		// cust_id is required: a token can only be used by the customer it was saved for.
		additional_info: z
			.any()
			.superRefine((info, ctx) => {
				const tokenDetails = info?.card_token_details;
				if (tokenDetails === undefined || tokenDetails === null) return;
				if (typeof info?.cust_id !== 'string' || !info.cust_id.trim()) {
					ctx.addIssue({
						path: ['cust_id'],
						code: z.ZodIssueCode.custom,
						message: 'cust_id is required when paying with card_token_details',
					});
				}
				for (const field of ['card_token', 'payflow_id']) {
					if (typeof tokenDetails?.[field] !== 'string' || !tokenDetails[field].trim()) {
						ctx.addIssue({
							path: ['card_token_details', field],
							code: z.ZodIssueCode.custom,
							message: `${field} must be a non-empty string`,
						});
					}
				}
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
			if (!val.customer_email) {
				//NOSONAR
				ctx.addIssue({
					//NOSONAR
					path: ['customer_email'],
					code: z.ZodIssueCode.custom,
					message: 'Email cannot be empty when EmailValidator is V1. Provide either spaces or a valid email.',
				});
			} else if (val.customer_email.length === 0) {
				//NOSONAR
				ctx.addIssue({
					path: ['customer_email'],
					code: z.ZodIssueCode.custom,
					message: 'Email cannot be empty when EmailValidator is V1. Provide either spaces or a valid email.',
				});
			} else {
				//NOSONAR
				// Check if email contains only spaces
				const hasNonSpaceChars = val.customer_email.trim().length > 0;

				if (hasNonSpaceChars) {
					// If it has non-space characters, it must be a valid email
					if (!emailRegex.test(val.customer_email)) {
						ctx.addIssue({
							path: ['customer_email'],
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
			if (!val.customer_email || val.customer_email.trim() === '') {
				//NOSONAR
				ctx.addIssue({
					path: ['customer_email'],
					code: z.ZodIssueCode.custom,
					message: 'Email is required',
				});
			} else {
				if (!emailRegex.test(val.customer_email)) {
					//NOSONAR
					ctx.addIssue({
						path: ['customer_email'],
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

		// Custom validation for customer_mobile: must be at least 5 digits (after removing non-digits)
		const digits = (val.customer_mobile || '').replace(/\D/g, '');
		if (digits.length < 5) {
			ctx.addIssue({
				path: ['customer_mobile'],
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

		// Validation for card_token
		if (val.additional_info?.card_token?.flag === true) {
			const nameRegex = /^[a-zA-Z]+$/;
			if (
				val.additional_info.card_token.card_fname !== undefined &&
				val.additional_info.card_token.card_fname !== null
			) {
				if (val.additional_info.card_token.card_fname.length === 0) {
					ctx.addIssue({
						path: ['additional_info', 'card_token', 'card_fname'],
						code: z.ZodIssueCode.custom,
						message: 'card_fname must have at least 1 character',
					});
				} else if (val.additional_info.card_token.card_fname.length > 30) {
					ctx.addIssue({
						path: ['additional_info', 'card_token', 'card_fname'],
						code: z.ZodIssueCode.custom,
						message: 'card_fname must not exceed 30 characters',
					});
				} else if (!nameRegex.test(val.additional_info.card_token.card_fname)) {
					ctx.addIssue({
						path: ['additional_info', 'card_token', 'card_fname'],
						code: z.ZodIssueCode.custom,
						message: 'card_fname can only contain alphabets',
					});
				}
			}
			if (
				val.additional_info.card_token.card_lname !== undefined &&
				val.additional_info.card_token.card_lname !== null
			) {
				if (val.additional_info.card_token.card_lname.length === 0) {
					ctx.addIssue({
						path: ['additional_info', 'card_token', 'card_lname'],
						code: z.ZodIssueCode.custom,
						message: 'card_lname must have at least 1 character',
					});
				} else if (val.additional_info.card_token.card_lname.length > 30) {
					ctx.addIssue({
						path: ['additional_info', 'card_token', 'card_lname'],
						code: z.ZodIssueCode.custom,
						message: 'card_lname must not exceed 30 characters',
					});
				} else if (!nameRegex.test(val.additional_info.card_token.card_lname)) {
					ctx.addIssue({
						path: ['additional_info', 'card_token', 'card_lname'],
						code: z.ZodIssueCode.custom,
						message: 'card_lname can only contain alphabets',
					});
				}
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

					// Check for destination.type first to determine if additional ratios are needed
					const destinationType = val.additional_info.point_conversion_details.destination.type;
					const isPointsDestination = destinationType && destinationType.includes('points');

					// If destination type includes "points", check for additional mandatory ratios
					if (isPointsDestination) {
						// Check for destination.point_aed_ratio
						if (!val.additional_info.point_conversion_details.destination) {
							// destination validation already done above, but double check
							ctx.addIssue({
								path: ['additional_info', 'point_conversion_details', 'destination'],
								code: z.ZodIssueCode.custom,
								message: 'destination is required when destination type includes points',
							});
						} else {
							// Validate destination.point_aed_ratio
							if (
								val.additional_info.point_conversion_details.destination.point_aed_ratio === undefined ||
								val.additional_info.point_conversion_details.destination.point_aed_ratio === null
							) {
								ctx.addIssue({
									path: ['additional_info', 'point_conversion_details', 'destination', 'point_aed_ratio'],
									code: z.ZodIssueCode.custom,
									message: 'point_aed_ratio is required in destination when destination type includes points',
								});
							} else {
								// Validation for point_aed_ratio - cannot be negative
								const aedRatio = parseFloat(val.additional_info.point_conversion_details.destination.point_aed_ratio);
								if (aedRatio < 0) {
									ctx.addIssue({
										path: ['additional_info', 'point_conversion_details', 'destination', 'point_aed_ratio'],
										code: z.ZodIssueCode.custom,
										message: 'point_aed_ratio cannot be negative',
									});
								}
							}
						}

						// Validate destination.partner_landing_cost_ratio
						if (
							val.additional_info.point_conversion_details.destination.partner_landing_cost_ratio === undefined ||
							val.additional_info.point_conversion_details.destination.partner_landing_cost_ratio === null
						) {
							ctx.addIssue({
								path: ['additional_info', 'point_conversion_details', 'destination', 'partner_landing_cost_ratio'],
								code: z.ZodIssueCode.custom,
								message: 'partner_landing_cost_ratio is required in destination when destination type includes points',
							});
						} else {
							// Validation for partner_landing_cost_ratio - cannot be negative
							const partnerRatio = parseFloat(
								val.additional_info.point_conversion_details.destination.partner_landing_cost_ratio
							);
							if (partnerRatio < 0) {
								ctx.addIssue({
									path: ['additional_info', 'point_conversion_details', 'destination', 'partner_landing_cost_ratio'],
									code: z.ZodIssueCode.custom,
									message: 'partner_landing_cost_ratio cannot be negative',
								});
							}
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

		// Validation for Capillary reward_rules and add_on_amount_rules
		// Triggered when the flat key "CAPILLARY:customer_id" is present in additional_info
		const capillaryCustomerId = val.additional_info?.['CAPILLARY:customer_id'];
		if (capillaryCustomerId !== undefined && capillaryCustomerId !== null) {
			// --- reward_rules validation ---
			const rewardRules = val.additional_info?.reward_rules;
			if (rewardRules !== undefined && rewardRules !== null) {
				if (!Array.isArray(rewardRules)) {
					ctx.addIssue({
						path: ['additional_info', 'reward_rules'],
						code: z.ZodIssueCode.custom,
						message: 'reward_rules must be an array',
					});
				} else {
					rewardRules.forEach((rule, ruleIdx) => {
						const rPath = ['additional_info', 'reward_rules', ruleIdx];

						// conversion_ratio: required, must be a number/decimal
						if (rule.conversion_ratio === undefined || rule.conversion_ratio === null) {
							ctx.addIssue({
								path: [...rPath, 'conversion_ratio'],
								code: z.ZodIssueCode.custom,
								message: 'conversion_ratio is required',
							});
						} else if (isNaN(Number(rule.conversion_ratio))) {
							ctx.addIssue({
								path: [...rPath, 'conversion_ratio'],
								code: z.ZodIssueCode.custom,
								message: 'conversion_ratio must be a number',
							});
						}

						// flow_type: required, must be a string
						if (rule.flow_type === undefined || rule.flow_type === null || rule.flow_type === '') {
							ctx.addIssue({
								path: [...rPath, 'flow_type'],
								code: z.ZodIssueCode.custom,
								message: 'flow_type is required',
							});
						} else if (typeof rule.flow_type !== 'string') {
							ctx.addIssue({
								path: [...rPath, 'flow_type'],
								code: z.ZodIssueCode.custom,
								message: 'flow_type must be a string',
							});
						}

						// max_redeemable_points: required, must be an integer
						if (rule.max_redeemable_points === undefined || rule.max_redeemable_points === null) {
							ctx.addIssue({
								path: [...rPath, 'max_redeemable_points'],
								code: z.ZodIssueCode.custom,
								message: 'max_redeemable_points is required',
							});
						} else if (!Number.isInteger(Number(rule.max_redeemable_points))) {
							ctx.addIssue({
								path: [...rPath, 'max_redeemable_points'],
								code: z.ZodIssueCode.custom,
								message: 'max_redeemable_points must be an integer',
							});
						}

						// payment_method: required, must be a string
						if (rule.payment_method === undefined || rule.payment_method === null || rule.payment_method === '') {
							ctx.addIssue({
								path: [...rPath, 'payment_method'],
								code: z.ZodIssueCode.custom,
								message: 'payment_method is required',
							});
						} else if (typeof rule.payment_method !== 'string') {
							ctx.addIssue({
								path: [...rPath, 'payment_method'],
								code: z.ZodIssueCode.custom,
								message: 'payment_method must be a string',
							});
						}

						// min_redeemable_points: required, must be an integer
						if (rule.min_redeemable_points === undefined || rule.min_redeemable_points === null) {
							ctx.addIssue({
								path: [...rPath, 'min_redeemable_points'],
								code: z.ZodIssueCode.custom,
								message: 'min_redeemable_points is required',
							});
						} else if (!Number.isInteger(Number(rule.min_redeemable_points))) {
							ctx.addIssue({
								path: [...rPath, 'min_redeemable_points'],
								code: z.ZodIssueCode.custom,
								message: 'min_redeemable_points must be an integer',
							});
						}

						// min_redeemable_points_cash_eq: required, must be a number/decimal
						if (rule.min_redeemable_points_cash_eq === undefined || rule.min_redeemable_points_cash_eq === null) {
							ctx.addIssue({
								path: [...rPath, 'min_redeemable_points_cash_eq'],
								code: z.ZodIssueCode.custom,
								message: 'min_redeemable_points_cash_eq is required',
							});
						} else if (isNaN(Number(rule.min_redeemable_points_cash_eq))) {
							ctx.addIssue({
								path: [...rPath, 'min_redeemable_points_cash_eq'],
								code: z.ZodIssueCode.custom,
								message: 'min_redeemable_points_cash_eq must be a number',
							});
						}

						// user_balance: required, must be an integer
						if (rule.user_balance === undefined || rule.user_balance === null) {
							ctx.addIssue({
								path: [...rPath, 'user_balance'],
								code: z.ZodIssueCode.custom,
								message: 'user_balance is required',
							});
						} else if (!Number.isInteger(Number(rule.user_balance))) {
							ctx.addIssue({
								path: [...rPath, 'user_balance'],
								code: z.ZodIssueCode.custom,
								message: 'user_balance must be an integer',
							});
						}

						// reward_buckets: required, must be an array
						if (rule.reward_buckets === undefined || rule.reward_buckets === null) {
							ctx.addIssue({
								path: [...rPath, 'reward_buckets'],
								code: z.ZodIssueCode.custom,
								message: 'reward_buckets is required',
							});
						} else if (!Array.isArray(rule.reward_buckets)) {
							ctx.addIssue({
								path: [...rPath, 'reward_buckets'],
								code: z.ZodIssueCode.custom,
								message: 'reward_buckets must be an array',
							});
						} else {
							rule.reward_buckets.forEach((bucket, bucketIdx) => {
								const bPath = [...rPath, 'reward_buckets', bucketIdx];

								// cash_eq: required, must be a string or decimal
								if (bucket.cash_eq === undefined || bucket.cash_eq === null || bucket.cash_eq === '') {
									ctx.addIssue({
										path: [...bPath, 'cash_eq'],
										code: z.ZodIssueCode.custom,
										message: 'cash_eq is required',
									});
								}

								// id: required, must be a string
								if (bucket.id === undefined || bucket.id === null || bucket.id === '') {
									ctx.addIssue({ path: [...bPath, 'id'], code: z.ZodIssueCode.custom, message: 'id is required' });
								} else if (typeof bucket.id !== 'string') {
									ctx.addIssue({ path: [...bPath, 'id'], code: z.ZodIssueCode.custom, message: 'id must be a string' });
								}

								// points: required, must be a string or integer
								if (bucket.points === undefined || bucket.points === null || bucket.points === '') {
									ctx.addIssue({
										path: [...bPath, 'points'],
										code: z.ZodIssueCode.custom,
										message: 'points is required',
									});
								}
							});
						}
					});
				}
			}

			// --- add_on_amount_rules validation ---
			const addOnAmountRules = val.additional_info?.add_on_amount_rules;
			if (addOnAmountRules !== undefined && addOnAmountRules !== null) {
				if (!Array.isArray(addOnAmountRules)) {
					ctx.addIssue({
						path: ['additional_info', 'add_on_amount_rules'],
						code: z.ZodIssueCode.custom,
						message: 'add_on_amount_rules must be an array',
					});
				} else {
					addOnAmountRules.forEach((rule, ruleIdx) => {
						const aPath = ['additional_info', 'add_on_amount_rules', ruleIdx];

						// payment_method_type: required, must be a string
						if (
							rule.payment_method_type === undefined ||
							rule.payment_method_type === null ||
							rule.payment_method_type === ''
						) {
							ctx.addIssue({
								path: [...aPath, 'payment_method_type'],
								code: z.ZodIssueCode.custom,
								message: 'payment_method_type is required',
							});
						} else if (typeof rule.payment_method_type !== 'string') {
							ctx.addIssue({
								path: [...aPath, 'payment_method_type'],
								code: z.ZodIssueCode.custom,
								message: 'payment_method_type must be a string',
							});
						}

						// fee: required, must be a string
						if (rule.fee === undefined || rule.fee === null || rule.fee === '') {
							ctx.addIssue({ path: [...aPath, 'fee'], code: z.ZodIssueCode.custom, message: 'fee is required' });
						} else if (typeof rule.fee !== 'string') {
							ctx.addIssue({ path: [...aPath, 'fee'], code: z.ZodIssueCode.custom, message: 'fee must be a string' });
						}

						// fee_description: required, must be a string
						if (rule.fee_description === undefined || rule.fee_description === null || rule.fee_description === '') {
							ctx.addIssue({
								path: [...aPath, 'fee_description'],
								code: z.ZodIssueCode.custom,
								message: 'fee_description is required',
							});
						} else if (typeof rule.fee_description !== 'string') {
							ctx.addIssue({
								path: [...aPath, 'fee_description'],
								code: z.ZodIssueCode.custom,
								message: 'fee_description must be a string',
							});
						}

						// sub_details: required, must be an array
						if (rule.sub_details === undefined || rule.sub_details === null) {
							ctx.addIssue({
								path: [...aPath, 'sub_details'],
								code: z.ZodIssueCode.custom,
								message: 'sub_details is required',
							});
						} else if (!Array.isArray(rule.sub_details)) {
							ctx.addIssue({
								path: [...aPath, 'sub_details'],
								code: z.ZodIssueCode.custom,
								message: 'sub_details must be an array',
							});
						} else {
							rule.sub_details.forEach((sub, subIdx) => {
								const sPath = [...aPath, 'sub_details', subIdx];

								// payment_method: required, must be a string
								if (sub.payment_method === undefined || sub.payment_method === null || sub.payment_method === '') {
									ctx.addIssue({
										path: [...sPath, 'payment_method'],
										code: z.ZodIssueCode.custom,
										message: 'payment_method is required',
									});
								} else if (typeof sub.payment_method !== 'string') {
									ctx.addIssue({
										path: [...sPath, 'payment_method'],
										code: z.ZodIssueCode.custom,
										message: 'payment_method must be a string',
									});
								}

								// fee: required, must be a string
								if (sub.fee === undefined || sub.fee === null || sub.fee === '') {
									ctx.addIssue({ path: [...sPath, 'fee'], code: z.ZodIssueCode.custom, message: 'fee is required' });
								} else if (typeof sub.fee !== 'string') {
									ctx.addIssue({
										path: [...sPath, 'fee'],
										code: z.ZodIssueCode.custom,
										message: 'fee must be a string',
									});
								}

								// applicable_per_unit: optional, can be null
								// No validation needed - null is explicitly allowed per spec

								// fee_description: required, must be a string
								if (sub.fee_description === undefined || sub.fee_description === null || sub.fee_description === '') {
									ctx.addIssue({
										path: [...sPath, 'fee_description'],
										code: z.ZodIssueCode.custom,
										message: 'fee_description is required',
									});
								} else if (typeof sub.fee_description !== 'string') {
									ctx.addIssue({
										path: [...sPath, 'fee_description'],
										code: z.ZodIssueCode.custom,
										message: 'fee_description must be a string',
									});
								}

								// merchant_equivalent_fee: optional — omit entirely to charge the fee in cash.
								// When present, must be a non-empty string or number (represents fee in reward points).
								if (sub.merchant_equivalent_fee !== undefined && sub.merchant_equivalent_fee !== null) {
									if (
										(typeof sub.merchant_equivalent_fee !== 'string' &&
											typeof sub.merchant_equivalent_fee !== 'number') ||
										sub.merchant_equivalent_fee === ''
									) {
										ctx.addIssue({
											path: [...sPath, 'merchant_equivalent_fee'],
											code: z.ZodIssueCode.custom,
											message: 'merchant_equivalent_fee must be a non-empty string or number',
										});
									}
								}
							});
						}
					});
				}
			}
		}
	});

module.exports = { createIntentSchema };
