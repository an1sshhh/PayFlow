const AppLog = require('../models/appLog');

/**
 * Logger service for consistent logging across the application
 */
const logger = {
    info: async (moduleName, message, meta = {}) => {
        try {
            await AppLog.create({
                level: 'info',
                module: moduleName,
                message,
                meta
            });
        } catch (err) {
            console.error('[LOGGER ERROR] Failed to log info:', err);
        }
    },

    warn: async (moduleName, message, meta = {}) => {
        console.warn(`[WARN] [${moduleName}] ${message}`, meta);
        try {
            await AppLog.create({
                level: 'warn',
                module: moduleName,
                message,
                meta
            });
        } catch (err) {
            console.error('[LOGGER ERROR] Failed to log warn:', err);
        }
    },

    error: async (moduleName, message, meta = {}) => {
        console.error(`[ERROR] [${moduleName}] ${message}`, meta);
        try {
            await AppLog.create({
                level: 'error',
                module: moduleName,
                message,
                meta
            });
        } catch (err) {
            console.error('[LOGGER ERROR] Failed to log error:', err);
        }
    }
};

module.exports = logger;
