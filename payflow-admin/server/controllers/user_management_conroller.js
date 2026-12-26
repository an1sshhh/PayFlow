const { loadModel, loadAllowedModel } = require("../utils/modelLoader");
const mongoose = require('mongoose');
const user_management = require("../models/user_management");
const { logChange } = require("../utils/auditWrite");
const login_attempts = require("../models/login_attempts");
const cards = require("../models/cards");
const upis = require("../models/upi");
const banks = require("../models/banks");
const wallets = require("../models/wallets");
const businesstypes = require("../models/businesstypes");
const bcrypt = require('bcryptjs');
const config = require("../config.js");
const AccountInformation = require("../models/account_information");
const user_preferences = require("../models/user_preferences");

const { validatePassword } = require('../utils/passwordPolicy');
const SessionService = require('../services/sessionService');

// Fields a user/merchant record edit must never set directly: credentials,
// session tokens, lockout state (changed only via the isLocked unlock flow)
// and login bookkeeping. Without this an edit could write a plaintext password
// or re-lock an account with a stale `locked` value from the form.
const PROTECTED_ACCOUNT_FIELDS = ['password', 'token', 'ref_token', 'locked', 'lockoutEnd',
    'passwordExpiration', 'lastLoginAt', 'previousLoginAt'];
const ACCOUNT_MODELS = ['user_management', 'merchant_login'];

function stripProtectedAccountFields(modelName, data) {
    if (!ACCOUNT_MODELS.includes(modelName) || !data) return data;
    const out = { ...data };
    PROTECTED_ACCOUNT_FIELDS.forEach(f => delete out[f]);
    return out;
}

/** Ends every session of a user who was just suspended (status true/undefined -> false). */
async function revokeIfSuspended(modelName, beforeDoc, afterDoc) {
    if (modelName !== 'user_management' || !afterDoc) return;
    if (afterDoc.status === false && (!beforeDoc || beforeDoc.status !== false)) {
        try {
            await SessionService.revokeActiveSessions(String(afterDoc._id), 'USER_SUSPENDED');
        } catch (err) {
            console.error('revokeIfSuspended failed:', err.message);
        }
    }
}

/** Another user already has this email (edit path; save() hooks don't run on findByIdAndUpdate). */
async function emailTakenByOther(email, id) {
    if (!email) return false;
    return !!(await user_management.exists({ email, _id: { $ne: id } }));
}


module.exports.user_management_config = async function (req, res) {
    if (req.params.id == undefined) {
        res.send({ config: outdata })
    } else {
        let user_managementdata = await user_management.findById(req.params.id);
        if (user_managementdata) {
            let isLocked = false;

            // Check if account is locked and lockout period hasn't expired
            if (user_managementdata.locked && user_managementdata.lockoutEnd && user_managementdata.lockoutEnd > new Date()) {
                isLocked = true;
            }

            // Add isLocked property to response
            const responseData = {
                ...user_managementdata.toObject(),
                isLocked: isLocked
            };

            res.send(responseData);
        } else {
            res.send({})
        }
    }
};



module.exports.create = async function (req, res) { // NOSONAR
    try {
        let model;
        try {
            model = loadModel(req.body.model);
            await require('../utils/modelPolicy').assertModelWriteAccess(req, req.body.model);
        } catch (policyErr) {
            return res.status(policyErr.status === 403 ? 403 : 400).send({ status: false, message: policyErr.message });
        }

        if (req.body && req.body.data) {
            if (req.body.data?.password) {
                const { name, first_name, last_name, email } = req.body.data;
                const checkPassword = validatePassword(req.body.data.password, [name, first_name, last_name, email]);
                // Falsy, not just undefined: an empty _id also takes the create path below.
                if (!checkPassword.valid && !req.body.data._id) {
                    return res.send({ status: false, message: checkPassword.message })
                }
            }

            // Clean the data - remove display fields and invalid schema fields
            let cleanData = { ...req.body.data };

            // Remove display fields that shouldn't be saved
            delete cleanData.is_blocked_display;
            delete cleanData.card_token_exp_display;
            delete cleanData.created_at_display;
            delete cleanData.id; // Use _id instead
            // Soft-delete fields are only changed by /base/admin-user/delete|restore.
            delete cleanData.is_deleted;
            delete cleanData.deleted_at;
            delete cleanData.deleted_by;
            delete cleanData.status_before_delete;

            // Only remove card_id if the model doesn't support it
            // mrt_card_token_details supports card_id, but card_token_details doesn't
            if (req.body.model === 'card_token_details') {
                delete cleanData.card_id; // Remove card_id for this model
                delete cleanData.mask_card_details; // This field doesn't exist in card_token_details schema
            }

            // Remove null/undefined values
            Object.keys(cleanData).forEach(key => {
                if (cleanData[key] === null || cleanData[key] === undefined || cleanData[key] === '') {
                    delete cleanData[key];
                }
            });

            // Only validate password for user management models
            if (req.body.model === 'user_management' && cleanData.password && !cleanData._id) { // NOSONAR
            }
            if (cleanData.isLocked === false && cleanData._id) {

                // Get current user data to retrieve lockoutEnd
                const currentUser = await user_management.findById(cleanData._id);

                if (currentUser && currentUser.lockoutEnd) {
                    
                    const newLockoutEnd = new Date(currentUser.lockoutEnd);
                    newLockoutEnd.setDate(newLockoutEnd.getDate() - 1);

                    await user_management.findByIdAndUpdate(
                        cleanData._id,
                        {
                            locked: false,
                            lockoutEnd: newLockoutEnd
                        },
                        { new: true }
                    );
                    await login_attempts.deleteMany({ email: cleanData.email, success: false });

                } else {
                    // If no lockoutEnd exists, just unlock the account
                    await user_management.findByIdAndUpdate(
                        cleanData._id,
                        {
                            locked: false,
                            lockoutEnd: null
                        },
                        { new: true }
                    );
                    await login_attempts.deleteMany({ email: cleanData.email, success: false });


                }

                // Remove isLocked from cleanData as it's not part of the schema
                delete cleanData.isLocked;
            }
            delete cleanData.isLocked;


            if (cleanData._id) {
                // Update existing record

                // Remove _id from the update data as it shouldn't be modified
                const updateData = stripProtectedAccountFields(req.body.model, { ...cleanData });
                const recordId = updateData._id;
                delete updateData._id;

                if (req.body.model === 'user_management' && await emailTakenByOther(updateData.email, recordId)) {
                    return res.send({ status: false, message: "Email already exists" });
                }

                // Add updated_at timestamp
                updateData.updated_at = new Date();

                // Record who made the change. Models that declare `updated_by`
                // (mst_card_token_details, …) get stamped from the verified JWT, so
                // the "Updated By" column is filled even though the edit form never
                // sends the field. Models without it are untouched — Mongoose strict
                // mode would drop the key anyway, and the schema maxlength (50) is
                // enforced by runValidators below.
                const actor = req.user && (req.user.first_name || req.user.email || req.user.id);
                if (actor && model.schema && model.schema.path("updated_by")) {
                    updateData.updated_by = String(actor).slice(0, 50);
                }

                // Capture the pre-update state for the audit before→after diff.
                const beforeDoc = await model.findById(recordId).lean();

                let m = await model.findByIdAndUpdate(recordId, updateData, {
                    new: true,
                    runValidators: true,
                    useFindAndModify: false
                });

                if (m) {
                    await revokeIfSuspended(req.body.model, beforeDoc, m);
                    // Assigning/changing a user's role is a distinct admin action from a
                    // generic field edit, so log it as "Role Assignment" instead of "Update".
                    const roleChanged =
                        req.body.model === 'user_management' &&
                        beforeDoc &&
                        String(beforeDoc.role || '') !== String(m.role || '');
                    const updateAction = roleChanged ? "Role Assignment" : "Update";
                    logChange({ req, action: updateAction, fallbackName: req.body.model, before: beforeDoc || {}, after: m });
                    res.send({ status: true, data: m, message: "Record updated successfully" });
                } else {
                    console.log("Record not found for ID:", recordId);
                    res.send({ status: false, message: "Record not found or update failed" });
                }
            } else {
                // Create new record

                // Only hash password for user management models
                if (req.body.model === 'user_management' && cleanData.password) {
                    const salt = await bcrypt.genSalt(require('../config').bcrypt_rounds);
                    const hash = await bcrypt.hash(cleanData.password, salt);
                    cleanData.password = hash;
                    cleanData.passwordExpiration = require('../utils/passwordExpiry').newPasswordExpiry();
                }

                let m = new model(cleanData);
                let savedDocument = await m.save();

                logChange({ req, action: "Create", fallbackName: req.body.model, before: {}, after: savedDocument });
                console.log('Document saved successfully:', savedDocument);
                res.send({ status: true, data: savedDocument, message: "Record created successfully" });
            }
        } else {
            res.send({ status: false, message: "Invalid request data" })
        }
    } catch (err) {
        console.error('Error in create function:', err);

        let errorMessage = "An error occurred while saving the record";

        // Handle specific MongoDB errors
        if (err.code === 11000) {
            errorMessage = "Record with this information already exists";
        } else if (err.name === 'ValidationError') {
            errorMessage = "Validation failed: " + Object.values(err.errors).map(e => e.message).join(', ');
        } else if (err.message) {
            errorMessage = err.message;
        }

        res.send({ status: false, message: errorMessage });
    }
};


module.exports.upoadfile = async function (req, res) {

}
module.exports.filter = async function (req, res) { // NOSONAR
    if (req.body && req.body.model) {
        let model = loadModel(req.body.model);
        let pagesize = req.body.pagesize | 10;
        let sortby = req.body.sortby ? req.body.sortby : "updatedAt";
        req.body.page = req.body.page ? req.body.page : 1;
        let skip = req.body.page ? (req.body.page * pagesize) - pagesize : 0
        let projection = {}
        let sortdirection = req.body.sortdirection | -1
        if (req.body.fields && req.body.fields.length > 0) {
            req.body.fields.forEach(element => {
                projection[element] = 1;
            });
        }

        let filters = {};
        if (req.body.filters) {
            Object.keys(req.body.filters).forEach(key => {
                if (req.body.filters) {
                    if (typeof req.body.filters[key] == "string" && req.body.filters[key].substring(0, 1) == "/") {
                        filters[key] = new RegExp(req.body.filters[key].substring(1, req.body.filters[key].length - 1));
                    } else {
                        filters[key] = req.body.filters[key];
                    }
                }
            });
        }
        console.log("Fliters ", filters);
        let result = await model.find(filters, projection).sort({ [sortby]: sortdirection }).limit(pagesize).skip(skip);
        let limit = await model.count(filters);
        let total_pages = (limit / pagesize) > Math.floor(limit / pagesize) ? Math.floor(limit / pagesize) + 1 : Math.floor(limit / pagesize);
        res.send({ items: result, total: limit, total_pages, current_page: req.body.page })
    } else {
        res.send({ items: [], total: 0, total_pages: 0, current_page: 0 })
    }
};

module.exports.list = async function (req, res) {
    let model = loadModel(req.body.model);
    let projection = {}
    if (req.body.fields && req.body.fields.length > 0) {
        req.body.fields.forEach(element => {
            projection[element] = 1;
        });
    }
    let m = await model.find({ status: true }, projection);
    res.send({ items: m })
};

module.exports.findById = async function (req, res) {
    let model = loadModel(req.body.model);
    let m = await model.findById(req.body.id, req.body.fields);
    res.send(m)
};

module.exports.updateById = async function (req, res) {
    let model;
    try {
        model = loadModel(req.params.model);
        await require('../utils/modelPolicy').assertModelWriteAccess(req, req.params.model);
    } catch (policyErr) {
        return res.status(policyErr.status === 403 ? 403 : 400).send({ status: false, message: policyErr.message });
    }
    // Never let a generic update overwrite credentials or session tokens.
    const updates = stripProtectedAccountFields(req.params.model, req.body || {});
    if (req.params.model === 'user_management' && await emailTakenByOther(updates.email, req.params.id)) {
        return res.send({ status: false, message: "Email already exists" });
    }
    const beforeDoc = req.params.model === 'user_management'
        ? await model.findById(req.params.id, { status: 1 }).lean() : null;
    let m = await model.findByIdAndUpdate(req.params.id, updates, { new: true })
    await revokeIfSuspended(req.params.model, beforeDoc, m);
    res.send(m)
};


module.exports.saveUserProfile = async function (req, res) {

    try {
        const user_id = req.user.id;
        const { first_name, last_name, company_name, contact_phone, company_site, avatar } = req.body;

        if (!first_name || !last_name || !company_name || !contact_phone || !company_site) {
            return res.status(400).send({ status: false, message: "All fields are required" });
        }

        let updateData = {
            first_name,
            last_name,
            name: `${first_name} ${last_name}`,
            company_name,
            company_site,
            phone_no: contact_phone,
        };


        if (avatar) {
            console.log("Processing avatar...");
            updateData.avatar = {
                data: Buffer.from(avatar, "base64"), // Convert Base64 to Buffer
                contentType: "image/png", // Assume PNG by default (modify as needed)
            };
        }

        let userProfile = await user_management.findOneAndUpdate(
            { _id: user_id },
            updateData,
            { new: true, upsert: false }
        );

        if (!userProfile) {
            return res.status(404).send({ status: false, message: "User not found" });
        }

        return res.status(200).send({ status: true, message: "Profile updated successfully", data: userProfile });

    } catch (error) {
        console.error("Error saving profile:", error);
        return res.status(500).send({ status: false, message: "Internal Server Error" });
    }
};

module.exports.getUserProfile = async function (req, res) {
    try {
        const user_id = req.user.id;
        const userProfile = await user_management.findOne({ _id: user_id });

        if (!userProfile) {
            return res.status(404).send({ status: false, message: "User profile not found" });
        }

        // Convert the image buffer to Base64 before sending
        let profileData = { ...userProfile._doc };
        if (userProfile.avatar && userProfile.avatar.data) {
            profileData.avatar = {
                contentType: userProfile.avatar.contentType,
                data: userProfile.avatar.data.toString("base64"),
            };
        }

        console.log("🚀 Sending Profile Data:", JSON.stringify(profileData, null, 2)); // Debugging

        res.status(200).send({ status: true, data: profileData });
    } catch (error) {
        console.error("❌ Error fetching user profile:", error);
        res.status(500).send({ status: false, message: "Internal Server Error" });
    }
};

// Save or Update Account Information
module.exports.saveAccountInformation = async function (req, res) {
    try {
        const user_id = req.user.id; // Get logged-in user ID from token
        const { username, language, timeZone, communication } = req.body;

        if (!username || !language || !timeZone) {
            return res.status(400).send({ status: false, message: "Username, Language, and Time Zone are required" });
        }

        let updateData = { username, language, timeZone, communication };

        let accountInfo = await AccountInformation.findOneAndUpdate(
            { user_id },
            updateData,
            { new: true, upsert: true } // Upsert to create if not found
        );

        res.status(200).send({ status: true, message: "Account Information saved successfully", data: accountInfo });

    } catch (error) {
        console.error("❌ Error saving account information:", error);
        res.status(500).send({ status: false, message: "Internal Server Error" });
    }
};

// Get Account Information
module.exports.getAccountInformation = async function (req, res) {
    try {
        console.log("getAccountInformation :::::>", req.user);

        if (!req.user || !req.user.id) {
            return res.status(400).send({ status: false, message: "User ID is missing in request" });
        }

        const user_id = new mongoose.Types.ObjectId(req.user.id);
        console.log("✅ Valid user_id:", user_id);

        const userWithAccountInfo = await user_management.aggregate([
            {
                $match: { _id: user_id }
            },
            {
                $lookup: {
                    from: "account_informations",
                    localField: "_id",
                    foreignField: "user_id",
                    as: "accountInfo"
                }
            },
            {
                $unwind: {
                    path: "$accountInfo",
                    preserveNullAndEmptyArrays: true
                }
            },
            {
                $project: {
                    _id: 0, // Exclude MongoDB `_id`
                    user_id: "$_id",
                    username: { $ifNull: ["$accountInfo.username", "$name"] }, // Use username, fallback to name
                    email: 1,
                    language: { $ifNull: ["$accountInfo.language", "en"] }, // Default to "en"
                    timeZone: { $ifNull: ["$accountInfo.timeZone", "GMT"] }, // Default to "GMT"
                    communication: { $ifNull: ["$accountInfo.communication", {}] } // Default to empty object
                }
            }
        ]);

        console.log("✅ Aggregated User Data:", userWithAccountInfo);

        if (!userWithAccountInfo.length) {
            return res.status(404).send({ status: false, message: "User or account information not found" });
        }

        res.status(200).send({ status: true, data: userWithAccountInfo[0] });

    } catch (error) {
        console.error("❌ ERROR IN getAccountInformation:", error);
        res.status(500).send({ status: false, message: "Internal Server Error" });
    }
};
// Only small identifier/enum values are accepted for appearance preferences —
// never raw color values or full theme configs.
const THEME_MODE_VALUES = ["light", "dark"];
const DARK_VARIANT_VALUES = ["slate", "dim", "midnight", "oled"];
const ACCENT_COLOR_VALUES = ["blue", "indigo", "violet", "teal", "emerald", "cyan", "amber", "rose"];
const CUSTOM_COLOR_ID_PATTERN = /^custom_\d+$/;

const DEFAULT_USER_PREFERENCES = {
    theme_mode: "light",
    dark_variant: "slate",
    accent_color: "blue",
    custom_color_id: null
};

// Save (upsert) the logged-in user's appearance preference identifiers.
module.exports.saveUserPreferences = async function (req, res) {
    try {
        const user_id = req.user.id;
        const { theme_mode, dark_variant, accent_color, custom_color_id } = req.body || {};

        let updateData = {};

        if (theme_mode !== undefined) {
            if (!THEME_MODE_VALUES.includes(theme_mode)) {
                return res.status(400).send({ status: false, message: "Invalid theme_mode" });
            }
            updateData.theme_mode = theme_mode;
        }

        if (dark_variant !== undefined) {
            if (!DARK_VARIANT_VALUES.includes(dark_variant)) {
                return res.status(400).send({ status: false, message: "Invalid dark_variant" });
            }
            updateData.dark_variant = dark_variant;
        }

        if (accent_color !== undefined) {
            if (!ACCENT_COLOR_VALUES.includes(accent_color)) {
                return res.status(400).send({ status: false, message: "Invalid accent_color" });
            }
            updateData.accent_color = accent_color;
        }

        if (custom_color_id !== undefined) {
            if (custom_color_id !== null && !CUSTOM_COLOR_ID_PATTERN.test(custom_color_id)) {
                return res.status(400).send({ status: false, message: "Invalid custom_color_id" });
            }
            updateData.custom_color_id = custom_color_id || null;
        }

        if (Object.keys(updateData).length === 0) {
            return res.status(400).send({ status: false, message: "No valid preference fields provided" });
        }

        const prefs = await user_preferences.findOneAndUpdate(
            { user_id },
            { $set: updateData },
            { new: true, upsert: true, runValidators: true }
        );

        res.status(200).send({ status: true, message: "Preferences saved successfully", data: prefs });
    } catch (error) {
        console.error("Error saving user preferences:", error);
        res.status(500).send({ status: false, message: "Internal Server Error" });
    }
};

// Fetch the logged-in user's appearance preference identifiers.
// Returns the default theme when the user has no saved preference yet.
module.exports.getUserPreferences = async function (req, res) {
    try {
        const user_id = req.user.id;
        const prefs = await user_preferences.findOne({ user_id }).lean();

        const data = prefs
            ? {
                theme_mode: prefs.theme_mode,
                dark_variant: prefs.dark_variant,
                accent_color: prefs.accent_color,
                custom_color_id: prefs.custom_color_id ?? null
            }
            : { ...DEFAULT_USER_PREFERENCES };

        res.status(200).send({ status: true, data });
    } catch (error) {
        console.error("Error fetching user preferences:", error);
        res.status(500).send({ status: false, message: "Internal Server Error" });
    }
};


