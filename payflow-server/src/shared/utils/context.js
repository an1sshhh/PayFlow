const { PaymentSource } = require('../../types/paymentMethods.js');
const { ActorType, Roles, isStaffRole } = require('../../types/roles.js');

/**
 * @typedef {object} RequestContext
 * @property {string} requestId          req.requestId - pass it to extraLogger / gateway clients
 * @property {{ type: string, id: string, email?: string|null, role?: string|null }} actor who is acting
 * @property {string|null} merchantId    effective merchant scope (null = staff without a merchant)
 * @property {string|null} role          panel role, or null for API key callers
 * @property {object} [merchantAccess] merchant panel permissions
 * @property {boolean} isStaff           super_admin or admin
 * @property {boolean} isSuperAdmin
 * @property {string} source             PaymentSource: 'api' (API key) or 'panel' (JWT)
 * @property {string|null} idempotencyKey value of the Idempotency-Key header, when accepted
 * @property {string|null} ip
 * @property {string|null} userAgent
 */

/**
 * Everything a service needs to know about the caller, extracted once in the controller so that
 * services never see req / res:
 *
 *   const result = await paymentService.createPayment(req.merchantId, validation.data, buildContext(req));
 *
 * @param {import('express').Request} req
 * @returns {RequestContext}
 */
function buildContext(req) {
	const actor = req.actor ?? { type: ActorType.SYSTEM, id: 'system' };
	const role = req.user?.role ?? null;
	return {
		requestId: req.requestId ?? '',
		actor,
		merchantId: req.merchantId ?? null,
		merchantAccess: req.merchantAccess,
		role,
		isStaff: isStaffRole(role),
		isSuperAdmin: role === Roles.SUPER_ADMIN,
		source: actor.type === ActorType.API_KEY ? PaymentSource.API : PaymentSource.PANEL,
		idempotencyKey: req.idempotencyKey ?? null,
		ip: req.ip ?? null,
		userAgent: req.get?.('user-agent') ?? null,
	};
}

/**
 * Context for work that no request started: job handlers, boot code, scripts.
 * @param {string} [requestId] e.g. the job id
 * @param {string} [name] which part of the system acts, e.g. 'payment.poll_status'
 * @returns {RequestContext}
 */
function systemContext(requestId = '', name = 'system') {
	return {
		requestId,
		actor: { type: ActorType.SYSTEM, id: name },
		merchantId: null,
		role: null,
		isStaff: false,
		isSuperAdmin: false,
		source: PaymentSource.API,
		idempotencyKey: null,
		ip: null,
		userAgent: null,
	};
}

module.exports = { buildContext, systemContext };
