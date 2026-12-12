const { Router } = require('express');

const controller = require('./controller.js');
const config = require('../../config.js');
const ApiError = require('../../core/ApiError.js');
const { authenticate } = require('../../middleware/auth.js');
const { requireRole } = require('../../middleware/roleAccessCheck.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { RoleSets } = require('../../types/roles.js');

/** Development tools do not exist in production: answer exactly like an unknown route. */
const developmentOnly = (req, res, next) => {
	if (!config.isProd) return next();
	return next(
		ApiError.notFound(`Route ${req.method} ${req.originalUrl.split('?')[0]} not found`, ErrorCodes.ROUTE_NOT_FOUND)
	);
};

// Mounted at /core/reconciliation (docs/CONTRACT.md section 13.13). Admin only.
const router = Router();

router.post(
	'/inject-discrepancy',
	developmentOnly,
	authenticate,
	requireRole(RoleSets.STAFF),
	controller.injectDiscrepancy
);

router.use(authenticate);
router.post('/run', requireRole(RoleSets.STAFF), controller.startRun);
router.post('/sync', requireRole(RoleSets.STAFF), controller.syncTransactions);
router.get('/reports', requireRole(RoleSets.STAFF), controller.listReports);
router.get('/reports/:reportId', requireRole(RoleSets.STAFF), controller.getReport);
router.get('/reports/:reportId/discrepancies', requireRole(RoleSets.STAFF), controller.listReportDiscrepancies);
router.get('/discrepancies', requireRole(RoleSets.STAFF), controller.listDiscrepancies);
router.patch('/discrepancies/:discrepancyId', requireRole(RoleSets.STAFF), controller.updateDiscrepancy);

module.exports = router;
