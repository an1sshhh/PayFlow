const { baseOptions, SUB, idField, defineModel, Schema } = require('../modelHelpers.js');

const actorSchema = new Schema(
	{
		type: { type: String, required: true }, // ActorType
		id: { type: String, required: true },
		email: { type: String, default: null },
		role: { type: String, default: null },
	},
	SUB
);

const changesSchema = new Schema(
	{
		before: { type: Schema.Types.Mixed, default: null },
		after: { type: Schema.Types.Mixed, default: null },
	},
	SUB
);

/** Audit trail: who did what, to which resource, when. Append-only. */
const activityLogSchema = new Schema(
	{
		_id: idField('activityLog'),
		merchantId: { type: String, default: null }, // null = platform level action
		actor: { type: actorSchema, required: true },
		action: { type: String, required: true }, // ActivityActions
		resourceType: { type: String, required: true }, // ActivityResourceTypes
		resourceId: { type: String, default: null },
		description: { type: String, default: '' },
		changes: { type: changesSchema, default: null },
		metadata: { type: Schema.Types.Mixed, default: () => ({}) },
		requestId: { type: String, default: null },
		ip: { type: String, default: null },
		userAgent: { type: String, default: null },
	},
	baseOptions('activity_logs', { timestamps: { createdAt: true, updatedAt: false } })
);

// Activity of a merchant, newest first.
activityLogSchema.index({ merchantId: 1, createdAt: -1 });
// Platform-wide activity for admins.
activityLogSchema.index({ createdAt: -1 });
// History of one resource.
activityLogSchema.index({ resourceType: 1, resourceId: 1, createdAt: -1 });
// Everything one user did.
activityLogSchema.index({ 'actor.id': 1, createdAt: -1 });
// Filter by action.
activityLogSchema.index({ action: 1, createdAt: -1 });

module.exports = defineModel('ActivityLog', activityLogSchema, 'activity_logs');
