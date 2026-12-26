const mongoose = require("mongoose");

const schedulerJourneyLogSchema = new mongoose.Schema({
    job_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'CronJob',
        required: true,
        index: true
    },
    step: {
        type: String,
        enum: [
            'report_generation',
            'report_generation_masked', 
            'report_generation_sftp', 
            'refund_report_generation', 
            'pgp_encryption', 
            'sftp_upload', 
            'email_notification',
            'enbd_email_notification', 
            'refund_email_notification', 
            'secondary_sftp_upload',
            // ENBD Report Journey Steps
            'enbd_refund_table_query',
            'enbd_order_table_query',
            'enbd_xls_points_processing',
            'enbd_report_summary',
            // Refund Report Journey Steps
            'refund_table_query',
            'order_table_query',
            'xls_points_processing',
            'refund_report_summary',
            'refund_report_skip',
            // Third Job - PGP Decrypt & Transfer
            'sftp_search_files',
            'sftp_download_outer_file',
            'pgp_decryption',
            'sftp_upload_decrypted',
            'cleanup_files',
            'refund_report_no_transactions'
        ],
        required: true
    },
    log_message: {
        type: String
    },
    retry: {
        type: Number,
        default: 0
    },
    step_status: {
        type: String,
        enum: ['pending', 'success', 'failed'],
        default: 'pending'
    },
    file_path: {
        type: String
    },
    file_name: {
        type: String
    },
    started_at: {
        type: Date,
        default: Date.now
    },
    completed_at: {
        type: Date
    },
    error_details: {
        type: Object
    },
    metadata: {
        type: Object
    },
    outprocessing_file_name: {
        type: String
    },
    outprocessing_file_status: {
        type: Boolean,
        default: false
    }
}, {
    timestamps: true
});

// Compound index for efficient querying
schedulerJourneyLogSchema.index({ job_id: 1, step: 1 });
schedulerJourneyLogSchema.index({ step_status: 1, retry: 1 });

module.exports = mongoose.model('SchedulerJourneyLog', schedulerJourneyLogSchema);
