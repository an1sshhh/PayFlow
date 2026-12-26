const { setCache } = require('./index');
const { CacheKey } = require('./types.js'); // Corrected import: CacheKey is an object
const ExchangeRate = require('../database/models/exchangeRates.js');
const RuleSetting = require('../database/models/ruleSetting.js');
// Import the new function to fetch security config
const { fetchSecurityConfigForCaching } = require('../shared/utils/common.js'); // Adjust path if needed

const preloadCache = async () => {

	try {
		// Preload Risk Data
		const riskData = await RuleSetting.find({}).lean();
		setCache(CacheKey.RISK_DATA, riskData, 60 * 60 * 24 * 2); // Cache for 2 days

		// Preload Exchange Rates
		const exchangeRates = await ExchangeRate.find({}).lean();
		setCache(CacheKey.EXCHANGE_RATES, exchangeRates, 60 * 60 * 24 * 2); // Cache for 2 days

		// Preload Security Configuration
		const securityConfig = await fetchSecurityConfigForCaching();
		// Using a TTL, e.g., 2 hours. Adjust as per how often you expect changes.
		// If it "hardly changes", a longer TTL like 2 days could also be appropriate.
		setCache(CacheKey.SECURITY_CONFIG, securityConfig, 60 * 60 * 24 * 2); // Cache for 2 days

	} catch (err) {
		console.error('❌ Error while preloading cache', err);
	}
};

module.exports = {
	preloadCache,
};
