
// Filter email alert configurations by merchant_id or email_id
exports.filterEmailAlerts = async (req, res) => {
    try {
        const { merchant_id, email_id } = req.body;
        const matchQuery = {};
        
        if (merchant_id) {
            matchQuery.merchant_ids = { $regex: merchant_id, $options: 'i' };
        }
        if (email_id) {
            matchQuery.emailids = { $regex: email_id, $options: 'i' };
        }

        const configs = await EmailConfig.aggregate([
            { $match: matchQuery },
            { $sort: { createdAt: -1 } },
            {
                $lookup: {
                    from: "merchants",
                    localField: "merchant_ids",
                    foreignField: "mid",
                    as: "merchant_details"
                }
            },
            {
                $addFields: {
                    merchant_names: {
                        $map: {
                            input: "$merchant_details",
                            as: "m",
                            in: "$$m.name"
                        }
                    }
                }
            },
            {
                $project: {
                    merchant_details: 0
                }
            }
        ]);

        res.status(200).json({
            status: true,
            data: configs
        });
    } catch (error) {
        res.status(500).json({
            status: false,
            message: 'Error filtering email alert configurations',
            error: error.message
        });
    }
};

const EmailConfig = require('../models/emailConfig');

exports.getEmailAlerts = async (req, res) => {
    try {
        const configs = await EmailConfig.aggregate([
            { $sort: { createdAt: -1 } },
            {
                $lookup: {
                    from: "merchants", // MongoDB collection name (should match your actual collection name)
                    localField: "merchant_ids",
                    foreignField: "mid",
                    as: "merchant_details"
                }
            },
            {
                $addFields: {
                    merchant_names: {
                        $map: {
                            input: "$merchant_details",
                            as: "m",
                            in: "$$m.name"
                        }
                    }
                }
            },
            {
                $project: {
                    merchant_details: 0 // Exclude full merchant objects if not needed
                }
            }
        ]);

        res.status(200).json({
            status: true,
            data: configs
        });
    } catch (error) {
        res.status(500).json({
            status: false,
            message: 'Error fetching email alert configurations',
            error: error.message
        });
    }
};

// Update email alert configuration by _id
exports.updateEmailAlert = async (req, res) => {
    try {
        const { id } = req.params;
        const { emailids, statuses, template_id, merchant_ids, is_active,rules, ruleCondition } = req.body;

        // Validation
        if (!emailids || !Array.isArray(emailids) || emailids.length === 0) {
            return res.status(400).json({
                status: false,
                message: 'At least one email address is required'
            });
        }
        if (!merchant_ids || !Array.isArray(merchant_ids) || merchant_ids.length === 0) {
            return res.status(400).json({
                status: false,
                message: 'At least one merchant is required'
            });
        }
        // Validate email format
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        const invalidEmails = emailids.filter(email => !emailRegex.test(email));
        if (invalidEmails.length > 0) {
            return res.status(400).json({
                status: false,
                message: `Invalid email format: ${invalidEmails.join(', ')}`
            });
        }

        const updated = await EmailConfig.findByIdAndUpdate(
            id,
            {
                $set: {
                    emailids: [...new Set(emailids)],
                    statuses: statuses || [],
                    template_id: template_id || '',
                    merchant_ids: merchant_ids,
                    is_active: is_active !== undefined ? is_active : true,
                     rules: rules || [],
                    ruleCondition: ruleCondition || 'AND'
                }
            },
            { new: true }
        );

        if (!updated) {
            return res.status(404).json({
                status: false,
                message: 'Email alert configuration not found'
            });
        }

        res.status(200).json({
            status: true,
            message: 'Email alert configuration updated successfully',
            data: updated
        });
    } catch (error) {
        console.error('Error updating email alert:', error);
        res.status(500).json({
            status: false,
            message: 'Error updating email alert configuration',
            error: error.message
        });
    }
};

// Delete email alert configuration by _id
exports.deleteEmailAlert = async (req, res) => {
    try {
        const { id } = req.params;
        const deleted = await EmailConfig.findByIdAndDelete(id);
        if (!deleted) {
            return res.status(404).json({
                status: false,
                message: 'Email alert configuration not found'
            });
        }
        res.status(200).json({
            status: true,
            message: 'Email alert configuration deleted successfully'
        });
    } catch (error) {
        console.error('Error deleting email alert:', error);
        res.status(500).json({
            status: false,
            message: 'Error deleting email alert configuration',
            error: error.message
        });
    }
};


exports.saveEmailAlert = async (req, res) => {
    try {
        const { emailids, statuses, template_id, merchant_ids, is_active, rules, ruleCondition } = req.body;

        // Validation
        if (!emailids || !Array.isArray(emailids) || emailids.length === 0) {
            return res.status(400).json({
                status: false,
                message: 'At least one email address is required'
            });
        }

        if (!merchant_ids || !Array.isArray(merchant_ids) || merchant_ids.length === 0) {
            return res.status(400).json({
                status: false,
                message: 'At least one merchant is required'
            });
        }

        // Validate email format
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        const invalidEmails = emailids.filter(email => !emailRegex.test(email));
        if (invalidEmails.length > 0) {
            return res.status(400).json({
                status: false,
                message: `Invalid email format: ${invalidEmails.join(', ')}`
            });
        }

        // Create new email configuration
        const emailConfig = new EmailConfig({
            emailids: [...new Set(emailids)], // Remove duplicates
            statuses: statuses || [],
            template_id: template_id || '',
            merchant_ids: merchant_ids,
            is_active: is_active !== undefined ? is_active : true,
              rules: rules || [],
            ruleCondition: ruleCondition || 'AND'
        });

        await emailConfig.save();

        res.status(201).json({
            status: true,
            message: 'Email alert configuration saved successfully',
            data: emailConfig
        });
    } catch (error) {
        console.error('Error saving email alert:', error);
        res.status(500).json({
            status: false,
            message: 'Error saving email alert configuration',
            error: error.message
        });
    }
};
