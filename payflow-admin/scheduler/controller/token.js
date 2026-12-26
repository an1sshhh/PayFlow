const TokenService = require('../sevices/token');
const config = require('../config.js');

/**
 * Execute token generation/refresh logic for multiple MIDs
 * Checks if token needs refresh (55 minutes passed) before calling API
 * @returns {Promise<Object>} Token execution result
 */
module.exports.execute = async () => {
    const tokenService = new TokenService();

    try {
        const MIDS = config.mids;

        if (!MIDS || MIDS.length === 0) {
            return {
                status: 'error',
                error: 'No MIDs configured',
            };
        }

        const results = [];
        let successCount = 0;
        let failureCount = 0;

        // Process each MID
        for (const mid of MIDS) {
            try {
                // Get or refresh token (will check 55-minute expiry internally)
                const result = await tokenService.getOrRefreshToken(mid);

                if (result.success) {
                    successCount++;
                    results.push({
                        mid,
                        status: 'success',
                        fromCache: result.fromCache,
                        message: result.message,
                    });
                } else {
                    failureCount++;
                    results.push({
                        mid,
                        status: 'error',
                        error: 'Token generation failed',
                    });
                }
            } catch (error) {
                failureCount++;
                results.push({
                    mid,
                    status: 'error',
                    error: error.message,
                });
            }
        }

        return {
            status: failureCount === 0 ? 'finish' : 'partial',
            totalMIDs: MIDS.length,
            successCount,
            failureCount,
            results,
        };

    } catch (error) {
        return {
            status: 'error',
            error: error.message,
        };
    }
};

