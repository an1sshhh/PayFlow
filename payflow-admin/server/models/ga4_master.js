const mongoose = require("mongoose");
const { adminLogsPlugin } = require('../middleware/audit');

/**
 * ga4_master
 * ----------
 * Central master list for GA4 event types and parameter types.
 *
 * Records are used in two places:
 *  - GA4 Masters management page (CRUD UI)
 *  - Analytics component "Add/Edit Parameter" modal (dynamic dropdowns)
 *
 * type  : distinguishes GA4 events ('event') from tracking parameters ('parameter')
 * name  : human-readable label shown in dropdowns
 * value : technical GA4 tracking key stored on the parameter record
 */
const ga4MasterSchema = new mongoose.Schema({
    type: {
        type: String,
        enum: ['event', 'parameter'],
        required: true
    },
    name: {
        type: String,
        required: true,
        maxlength: 100
    },
    value: {
        type: String,
        required: true,
        maxlength: 100
    },
    isActive: {
        type: Boolean,
        default: true
    }
}, { timestamps: true });

// Unique compound indexes — prevent duplicate value or name within the same type
ga4MasterSchema.index({ type: 1, value: 1 }, { unique: true });
ga4MasterSchema.index({ type: 1, name: 1 }, { unique: true });

// Supporting index for efficient dropdown-population queries
// (e.g. { type: 'event', isActive: true }, sorted by name)
ga4MasterSchema.index({ type: 1, isActive: 1, name: 1 });

ga4MasterSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model('ga4_master', ga4MasterSchema);
