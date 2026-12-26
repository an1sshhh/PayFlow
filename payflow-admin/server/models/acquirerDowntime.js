const mongoose = require('mongoose');

const acquirerDowntimeSchema = new mongoose.Schema(
    {
        code: { type: String, required: true },
        name: { type: String, required: true },
        type: { type: String, required: true },
        acquirer_id: { type: mongoose.Schema.Types.ObjectId, required: true, ref: 'Acquirer' },
        error: { type: Object },
        count: { type: Number, default: 1 },
    },
    { timestamps: true }
);

module.exports = mongoose.model('acquirer_downtimes', acquirerDowntimeSchema, 'acquirer_downtimes');



