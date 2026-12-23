const { baseOptions, SUB, idField, moneyField, defineModel, Schema } = require('../modelHelpers.js');

/**
 * A merchant's risk controls (Merchant > Velocity & Monitoring; docs/CONTRACT.md 8.9 and 13.2):
 * at most one document per merchant, written only by PUT /core/merchants/:id/monitoring-rules and
 * PUT /core/merchants/:id/velocity-limits (src/modules/merchant/riskSettings.js). No document =
 * no rules and limits off. Payment creation reads it before routing.
 */

const whitelistIpSchema = new Schema(
	{
		value: { type: String, required: true }, // IPv4
		rangeEnd: { type: String, default: null }, // IPv4 >= value; null = the single address
		active: { type: Boolean, default: true },
	},
	SUB
);

// Every value is stored normalised (src/shared/utils/riskMatch.js).
const monitoringRulesSchema = new Schema(
	{
		whitelistIps: { type: [whitelistIpSchema], default: () => [] },
		blockedEmails: { type: [String], default: () => [] }, // lower case
		blockedPhones: { type: [String], default: () => [] }, // digits only, 7-15
		blockedVpas: { type: [String], default: () => [] }, // lower case name@handle
		blockedDomains: { type: [String], default: () => [] }, // lower case host name
		allowedCurrencies: { type: [String], default: () => [] }, // Currency; [] = every currency
		updatedAt: { type: Date, default: null }, // last PUT
		updatedBy: { type: String, default: null }, // user id
	},
	SUB
);

// Minor units; 0 = none. threshold <= limit when both are set.
const thresholdLimitSchema = new Schema(
	{
		threshold: moneyField({ default: 0, min: 0 }),
		limit: moneyField({ default: 0, min: 0 }),
	},
	SUB
);

const entry = () => ({ type: thresholdLimitSchema, default: () => ({}) });

const velocityLimitsSchema = new Schema(
	{
		active: { type: Boolean, default: false },
		// The merchant's defaultCurrency when the limits were saved: only payments in it are checked
		// and counted.
		currency: { type: String, default: null },
		periods: {
			type: new Schema(
				{
					daily: entry(),
					weekly: entry(),
					monthly: entry(),
					quarterly: entry(),
					halfYearly: entry(),
					yearly: entry(),
				},
				SUB
			),
			default: () => ({}),
		},
		perTransaction: {
			type: new Schema({ card: entry(), upi: entry(), wallet: entry(), netbanking: entry() }, SUB),
			default: () => ({}),
		},
		updatedAt: { type: Date, default: null }, // last PUT
		updatedBy: { type: String, default: null }, // user id
	},
	SUB
);

const merchantRiskSettingsSchema = new Schema(
	{
		_id: idField('merchantRiskSettings'),
		merchantId: { type: String, required: true },
		monitoringRules: { type: monitoringRulesSchema, default: () => ({}) },
		velocityLimits: { type: velocityLimitsSchema, default: () => ({}) },
	},
	baseOptions('merchant_risk_settings')
);

// One document per merchant; the lookup of every payment creation.
merchantRiskSettingsSchema.index({ merchantId: 1 }, { unique: true });

module.exports = defineModel('MerchantRiskSettings', merchantRiskSettingsSchema, 'merchant_risk_settings');
