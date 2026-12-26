// sonarignore
let BaseControl = require("./base.controller");
const { isLoginTicketValid, consumeLoginTicket } = require("../services/loginTicket");
const { isAdminUserInactive, inactiveUserMessage } = require("../utils/adminUserStatus");
const { generateResetToken, hashResetToken, isWellFormedResetToken } = require("../services/resetToken");
let bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
let mongoose = require('mongoose');
const config = require("../config.js");
const Users = require("../models/user_management");
const passwordHistory = require('../models/passwordHistory')
const loginAttempts = require('../models/login_attempts')
const { isAllowedLoginEmail, loginDomainMessage } = require('../utils/loginDomain');
const { rememberDevice } = require('../services/loginAlerts');
const { sendPasswordChangedAlert } = require('../services/passwordAlerts');
const axios = require("axios");
const merchantaccess = require('../middleware/merchantAccess.js');
const SessionService = require("../services/sessionService");
const { stampSuccessfulLogin } = require("../services/userLoginService");
const { validatePassword } = require('../utils/passwordPolicy');

const {
    decrypt
} = require("../services/crypto")

// Import cookie manager for secure token storage
const { setAuthCookie, setRefreshCookie, clearAuthCookies, getAuthCookie } = require("../utils/cookieManager");

let SALT_WORK_FACTOR = config.bcrypt_rounds;

// Password expiry is computed per change (see utils/passwordExpiry.js). The old
// module-level date was fixed at server start, so expiry drifted.
const { newPasswordExpiry, needsExpiryReset, isExpired, passwordStatus } = require("../utils/passwordExpiry");
const user_role = require("../models/role");
const user_reset_password = require("../models/user_reset_password");

const email = require("../services/email");
const {
    promisify
} = require('util');
let session;
const crypto = require('crypto');
const randomBytesAsync = promisify(crypto.randomBytes);
const {
    encrypt
} = require("../services/crypto")

const useragent = require('user-agent');
const AdminLogs = require("../models/adminLogs");
const merchant_reset_password = require("../models/merchant_reset_password");
const Merchant_Login = require("../models/merchant_login");
const merchant_login = require("../models/merchant_login");
const mrtPasswordHistory = require('../models/merchantPasswordHistory');
const refreshTokens = [];

/**
 * De-duplicate permission_master rows by (parent, label) so a module stored
 * more than once in the DB (e.g. a duplicated "BIN Configuration" row under
 * Masters) renders only once in the sidebar / role pickers.
 * Rows are expected to be pre-sorted (order asc, label asc) — the first
 * occurrence is kept.
 */
function dedupePermissionRows(rows) {
    const seen = new Set();
    return rows.filter((row) => {
        const key = `${row.parentId || 'root'}|${String(row.label || '').trim().toLowerCase()}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}




module.exports.getSideMenuAccess = async (req, res) => {
    try {
        const user = await Users.findById(req.user.id, {
            first_name: 1,
            last_name: 1,
            email: 1,
            role: 1,
            site_id: 1
        });

        // Build the full sidebar structure from permission_master (admin panel, active rows only)
        // Sort by order first, then alphabetically by label for items with the same order
        const rows = await PermissionMaster.find({ panel: 'admin', status: true }).sort({ order: 1, label: 1 }).lean();

        // De-duplicate so a menu module stored more than once under a section
        // (e.g. a duplicated "BIN Configuration" row under Masters) shows once.
        const uniqueRows = dedupePermissionRows(rows);

        // Reconstruct the grouped menu: parent rows -> children
        const parentRows = uniqueRows.filter(r => !r.parentId);
        const sidemenus = parentRows.map(parent => ({
            label: parent.label,
            icon: parent.icon || '',
            expanded: false,
            children: uniqueRows
                .filter(r => r.parentId === parent.pageId)
                .map(child => ({
                    label: child.label,
                    hideLine: true,
                    hideArrow: true,
                    route: child.route || '',
                    expanded: false,
                    children: undefined,
                    access: child.access || [],
                    svg: child.svg || ''
                }))
        }));

        let final = [];

        if (user.role.toLowerCase() !== 'admin') {
            const u_roll = await user_role.findById(user.role, { access: 1 });

            if (!u_roll || !u_roll.access || u_roll.access.length === 0) {
                // Role not found or empty — show full sidebar as fallback
                final = sidemenus;
            } else {
                // Build sidebar directly from the role's saved hierarchical access data
                // Each parent has: title, icon, order, route, children: [{title, route, order, access}]
                for (const parent of u_roll.access) {
                    // Filter children that have at least one granted permission
                    // and de-duplicate by title so the same page never renders twice
                    const seenChildTitles = new Set();
                    const grantedChildren = (parent.children || [])
                        .filter(child => child.access && child.access.some(a => a.access === true))
                        .filter(child => {
                            const titleKey = String(child.title || '').trim().toLowerCase();
                            if (seenChildTitles.has(titleKey)) return false;
                            seenChildTitles.add(titleKey);
                            return true;
                        })
                        .map(child => ({
                            label: child.title,
                            hideLine: true,
                            hideArrow: true,
                            route: child.route || '',
                            expanded: false,
                            children: undefined,
                            access: child.access.filter(a => a.access).map(a => a.name),
                            svg: child.icon || '',
                            order: child.order || 0
                        }))
                        .sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));

                    // Check if parent itself has granted access
                    const parentGranted = parent.access && parent.access.some(a => a.access === true);

                    // Show parent if it has granted children OR its own access is granted
                    if (grantedChildren.length > 0 || parentGranted) {
                        final.push({
                            label: parent.title,
                            icon: parent.icon || '',
                            expanded: false,
                            order: parent.order || 0,
                            route: parent.route || '',
                            access: parent.access ? parent.access.filter(a => a.access).map(a => a.name) : [],
                            children: grantedChildren
                        });
                    }
                }

                // Sort parents by order
                final.sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
            }
        } else {
            // Admin gets everything from permission_master
            final = sidemenus;
        }

        // Fallback: if final is still empty, show full sidebar
        if (final.length === 0) {
            final = sidemenus;
        }

        final = final.filter(Boolean);
        res.status(200).json(final);
    } catch (e) { //NOSONAR

        if (res.locals && res.locals.logError) {
            res.locals.logError(e, {
                source: 'MANUAL_CATCH_BLOCK',
                operation: 'getSideMenuAccess',
                userId: req.user?.id
            });
        }
        res.status(200).send({
            status: false,
            message: "Invalid token"
        });
    }
}

module.exports.getHeaderMenuAccess = async (req, res) => {
    try {
        const user = await Users.findById(req.user.id, {
            first_name: 1,
            last_name: 1,
            email: 1,
            role: 1,
            site_id: 1
        });
        let final = []
        let sidemenus = await access.header()
        if (user.role.toLowerCase() == "admin") {
            sidemenus = sidemenus.filter(result => {
                if (result.roles.indexOf(user.role) !== -1) {
                    return true;
                }
            });
            final = sidemenus
        } else {
            const u_roll = await user_role.findById((user.role), {
                access: 1
            });
            // A deleted or empty role grants no menus (instead of crashing).
            ((u_roll && Array.isArray(u_roll.access)) ? u_roll.access : []).forEach(result => {
                if (result && Array.isArray(result.access) && result.access[0] && result.access[0].access === true) {
                    let split_menu_left, split_menu_right
                    if (result.title.includes("-")) {
                        let s_menue = []
                        split_menu_right = result.title.split("-")[1]
                        split_menu_left = result.title.split("-")[0]

                        let obj = sidemenus.find(o => o.title === split_menu_left);
                        if (obj) {

                            s_menue = obj.submenu.filter(submenu => submenu.title.toLowerCase() == split_menu_right.toLowerCase())
                            let temp_obj = JSON.parse(JSON.stringify(obj))
                            s_menue[0].access = []
                            result.access.forEach(menu => {
                                if (menu.access) {
                                    s_menue[0].access.push(menu.name)
                                }
                            })
                            temp_obj.submenu = s_menue
                            const fina_obj = final.find(o => {
                                if (o && o.title === split_menu_left) {
                                    return true
                                }
                            })
                            if (fina_obj) {
                                fina_obj.submenu.push(s_menue[0])
                            } else {
                                final.push(temp_obj)
                            }
                        }
                    } else {
                        let obj = sidemenus.find(o => o.title === result.title);
                        if (obj) {
                            final.push(obj)
                        }
                    }
                }
            });

        }




        final = final.filter(function (element) {
            return element !== undefined;
        });

        res.status(200).json(final);

    } catch (e) {  //NOSONAR
        res.status(200).send({
            status: false,
            message: "Invalid token"
        });
    }
}
/**
 * GET /api/auth/password-status — expiry info for the logged-in user, used by
 * the app to show "your password expires in N days".
 */
module.exports.passwordStatus = async (req, res) => {
    try {
        const user = await Users.findById(req.user.id, { passwordExpiration: 1 }).lean();
        if (!user) {
            return res.status(404).send({ status: false });
        }
        return res.send({ status: true, ...passwordStatus(user.passwordExpiration) });
    } catch (e) { // NOSONAR
        return res.status(500).send({ status: false });
    }
}

module.exports.verify = async (req, res) => {
    try {
        const user = await Users.findById(req.user.id, {
            first_name: 1,
            last_name: 1,
            email: 1,
            role: 1,
            site_id: 1,
            token: 1
        });
        if (req.headers['x-access-token'] != user.token) {
            res.status(403).send({
                status: false,
                message: "Session Timeout"
            })
            return;
        }
        if (!user) {
            res.status(403).send({
                status: false,
                message: "Invalid token"
            })
        }
        res.status(200).json(user);


    } catch (e) { //NOSONAR
        res.status(403).send({
            status: false,
            message: "Invalid token"
        });
    }
}

module.exports.login = async function (req, res) { // NOSONAR
    // Email/password must be plain strings: an object such as {"$ne": null}
    // would otherwise be used as a MongoDB operator and match any user.
    if (!req.body || typeof req.body.email !== 'string' || typeof req.body.password !== 'string') {
        return res.status(200).send({ status: false, msg: "Wrong password" });
    }
    // Only company email domains may sign in (config.allowed_login_domains).
    if (!isAllowedLoginEmail(req.body.email)) {
        return res.status(200).send({ status: false, msg: loginDomainMessage() });
    }

    const lockoutEndString = await Users.findOne({
        email: req.body.email

    }, {
        locked: 1,
        lockoutEnd: 1
    });

    let lockoutEnd = undefined // NOSONAR

    if (lockoutEndString && lockoutEndString.lockoutEnd) {
        lockoutEnd = new Date(lockoutEndString.lockoutEnd);
    }
    let now = new Date();

    if (lockoutEnd != undefined && !isNaN(lockoutEnd.getTime())) {
        if (now.getTime() > lockoutEnd.getTime()) {
        } else {
            res.status(200).send({
                status: false,
                msg: "locked",
                lockTimeMinutes: config.loginLockTimeMinutes
            });
            return false;
        }
    }
    const userAgent = useragent.parse(String(req.headers['user-agent'] || ''));
    if (req.body) {
        let model = require("../models/user_management");
        let m = await model.findOne({
            email: req.body.email,
            fields: req.body.fields
        });


        if (m != null && m != undefined) {
            let result = await bcrypt.compare(req.body.password, m.password);

            if (result == true) { // NOSONAR

                // Suspended or deleted users cannot sign in. Legacy users with
                // no status field are treated as active.
                if (isAdminUserInactive(m)) {
                    return res.status(200).send({
                        status: false,
                        msg: inactiveUserMessage(m)
                    });
                }

                // MFA gate: the session is only created after the OTP has been
                // verified. checkOtp returns a one-time ticket for this email;
                // it is checked here and used up just before the session is made.
                if (!(await isLoginTicketValid(m.email, req.body.otpTicket))) {
                    return res.status(200).send({
                        status: false,
                        msg: "OTP verification required"
                    });
                }

                //check for login attempts
                await loginAttempts.deleteMany({
                    email: m.email,
                    success: false
                });

                // Users with no expiry, or one beyond the policy (old 2050 admin
                // exemption, old 90-day dates), get a fresh window from today
                // instead of being locked out on their first login after deploy.
                if (needsExpiryReset(m.passwordExpiration)) {
                    m.passwordExpiration = newPasswordExpiry();
                    await model.updateOne({
                        email: req.body.email
                    }, {
                        passwordExpiration: m.passwordExpiration
                    });
                }


                await model.updateOne({
                    email: req.body.email
                }, {
                    locked: false

                });


                // end of login attempts


                // Password + OTP passed on this device: remember it, so later
                // sign-ins from it send LOGIN_INITIATED instead of the
                // NEW_DEVICE_LOGIN alert (see services/loginAlerts.js, which
                // replaces the old user-agent comparison here).
                await rememberDevice(m.email, req, req.body.deviceId);

                // Check if the password has expired
                if (isExpired(m.passwordExpiration)) {

                    // Stop here: an expired password must not get a session.
                    return res.status(200).send({
                        msg: "Password Expired"
                    });

                }

                const deviceId = req.body.deviceId;
                const forceLogin = req.body.force === true || req.body.force === 'true';

                if (config.enforceSessionLimit && !forceLogin) {
                    const uid = m._id.toString();
                    // Only a session whose refresh token is still valid counts;
                    // stale rows are deactivated inside the helper.
                    const existing = await SessionService.getLiveSessionOnOtherDevice(uid, deviceId);

                    if (existing) {
                        const info = existing.deviceInfo || {};
                        const activeSession = {
                            device: info.device || 'Unknown',
                            os: info.os || 'Unknown',
                            browser: info.browser || 'Unknown',
                            ipAddress: info.ipAddress || 'Unknown',
                            loginAt: existing.createdAt || null,
                            lastActivity: existing.lastActivity || existing.updatedAt || null
                        };

                        return res.status(200).send({
                            status: false,
                            code: 'SESSION_ALREADY_ACTIVE',
                            message: 'This account is already logged in on another device.',
                            activeSession
                        });
                    }
                }

                // Login is now guaranteed to succeed (past the lockout, password-expiry,
                // and session-limit gates) — stamp last-login for intrusion-detection display.
                // Never throws / never blocks login (see stampSuccessfulLogin).
                // Use up the OTP ticket. Atomic: a ticket can create only one session.
                if (!(await consumeLoginTicket(m.email, req.body.otpTicket))) {
                    return res.status(200).send({
                        status: false,
                        msg: "OTP verification required"
                    });
                }

                await stampSuccessfulLogin(m._id);

                // Generate access token
                const accessToken = generateAccessToken(m);
                const refreshToken = generateRefreshToken(m);
                // Store the refresh token

                let enc_token = encrypt(accessToken)
                let enc_ref_token = encrypt(refreshToken)
                // update login token
                await model.updateOne({
                    email: req.body.email
                }, {
                    token: enc_token,
                    ref_token: enc_ref_token
                });
                const pwd_history = await passwordHistory.findOne({
                    "email": req.body.email
                })
                if (pwd_history == null) {
                    let pwd = {};

                    pwd.email = req.body.email
                    pwd.passwords = [m.password]

                    await passwordHistory(pwd).save()
                }

                // At time login save

                try {
                    const session = await SessionService.createSession({
                        userId: m._id.toString(),
                        email: m.email,
                        sessionToken: enc_token,
                        refreshToken: enc_ref_token,
                        req: req
                    });

                    if (config.enforceSessionLimit) {
                        await SessionService.revokeActiveSessions(
                            m._id.toString(),
                            forceLogin ? 'SESSION_SWITCH' : 'NEW_LOGIN',
                            session && session._id
                        );
                    }

                } catch (sessionError) {
                    console.error('Session management failed:', sessionError.message);
                    // Continue with login even if session management fails
                }

                // Store tokens in secure httpOnly cookies instead of sending in response
                setAuthCookie(res, enc_token);
                setRefreshCookie(res, enc_ref_token);

                // Audit: successful login
                try {
                    await AdminLogs.addLogs({
                        req,
                        module_name: "Authentication",
                        module_label: "Authentication",
                        module_id: m._id,
                        action: "Login",
                        action_description: `User ${m.email} logged in`,
                        status: "Success",
                        created_by: m._id,
                        created_by_name: m.name,
                        user_role: m.role,
                        is_session: true,
                        old_data: JSON.stringify({}),
                        new_data: JSON.stringify({ email: m.email })
                    });
                } catch (error) {
                    console.error("Login audit log failed:", error.message);
                }

                // Preserve the owner's identity before m is reassigned to the response.
                const ownerEmail = m.email;
                const ownerName = m.first_name || m.name || '';

                // Send response WITHOUT tokens (tokens are now in httpOnly cookies)
                m = {
                    status: true,
                    user_name: m.name,
                    id: m._id,
                    email: m.email,
                    // token and ref_token are now stored in httpOnly cookies, not sent in response
                    currency: config.currency,
                    role: m.role,
                    rid: m.rid
                };

                res.send(m)

                if (forceLogin) {
                    setImmediate(() => sendSingleActiveSessionMail(ownerEmail, req, userAgent, ownerName));
                }
                return;

            } else {


                const loginDetails = {
                    email: m.email,
                    userAgent: userAgent,
                    ipAddress: userAgent.version,
                    success: false
                };

                await loginAttempts(loginDetails).save();

                // Audit: failed login (wrong password)
                try {
                    await AdminLogs.addLogs({
                        req,
                        module_name: "Authentication",
                        module_label: "Authentication",
                        module_id: m._id,
                        action: "Failed_Login",
                        action_description: `Failed login attempt for ${m.email} (wrong password)`,
                        status: "Failure",
                        is_error: true,
                        created_by: m._id,
                        created_by_name: m.name,
                        user_role: m.role,
                        old_data: JSON.stringify({}),
                        new_data: JSON.stringify({ email: m.email })
                    });
                } catch (error) {
                    console.error("Failed-login audit log failed:", error.message);
                }

                let logindata = await loginAttempts.find({
                    email: req.body.email,
                    success: false
                })
                if (logindata.length > config.loginMaxAttempts - 1) {
                    const lockoutStart = new Date();
                    const lockoutEnd = new Date(lockoutStart.getTime() + config.loginLockTimeMinutes * 60 * 1000); // Add 30 minutes in milliseconds
                    await model.updateOne({
                        email: req.body.email
                    }, {
                        lockoutEnd: lockoutEnd,
                        locked: true
                    });
                    res.send({
                        status: false,
                        msg: "Invalid login attempts",
                        lockTimeMinutes: config.loginLockTimeMinutes
                    });

                } else {
                    const remainingAttempts = config.loginMaxAttempts - logindata.length;
                    res.send({
                        status: false,
                        msg: "Wrong password",
                        remainingAttempts: remainingAttempts
                    })

                }

            }
        } else {

            const loginDetails = {
                email: req.body.email,
                userAgent: userAgent,
                ipAddress: userAgent.version,
                success: false
            };

            await loginAttempts(loginDetails).save();

            let logindata = await loginAttempts.find({
                email: req.body.email,
                success: false
            })
            if (logindata.length > 6) {
                const lockoutStart = new Date();
                const lockoutEnd = new Date(lockoutStart.getTime() + 30 * 60 * 1000); // Add 30 minutes in milliseconds
                await model.updateOne({
                    email: req.body.email
                }, {
                    lockoutEnd: lockoutEnd,
                    locked: true
                });

                res.send({
                    status: false,
                    message: "Invalid login attempts",
                    lockTimeMinutes: config.loginLockTimeMinutes
                });


            } else {
                const remainingAttempts = 6 - logindata.length;
                res.send({
                    status: false,
                    msg: "Wrong password",
                    remainingAttempts: remainingAttempts
                });

            }

        }

    } else {


        res.send({
            status: false
        })
    }
};

module.exports.refreshToken = async function (req, res) {
    let model = require("../models/user_management");
    const UserSession = require('../models/user_session');

    // Try to get refresh token from cookie first (new secure method)
    let refreshToken = req.cookies['refreshToken'];

   
    if (!refreshToken) {
        return res.status(403).json({
            status: false,
            message: 'Refresh token is required',
            code: 'REFRESH_TOKEN_MISSING'
        });
    }

    try {
        const descrypt_token = decrypt(refreshToken);
        const user = jwt.verify(descrypt_token, config.JWT_KEY, { algorithms: ["HS256"] });

        // A user suspended or deleted after signing in must not keep refreshing tokens.
        const account = await Users.findById(user.id, { status: 1, is_deleted: 1 }).lean();
        if (!account || isAdminUserInactive(account)) {
            await SessionService.revokeActiveSessions(user.id, 'USER_SUSPENDED');
            clearAuthCookies(res);
            return res.status(403).json({
                status: false,
                message: 'Account suspended or removed',
                code: 'ACCOUNT_INACTIVE'
            });
        }

        const claims = {
            id: user.id,
            first_name: user.first_name,
            email: user.email,
            role: user.role,
        };
        const accessToken = generateAccessToken(claims);
        let enc_token = encrypt(accessToken);
        // Rotate the refresh token too, but keep the original expiry so a
        // session can't be extended past its login-time limit by refreshing.
        const newRefreshToken = jwt.sign({ ...claims, exp: user.exp }, config.JWT_KEY, { algorithm: 'HS256' });
        let enc_ref_token = encrypt(newRefreshToken);

        // Only refresh a session that is still active and not idle — otherwise a
        // timed-out / logged-out session could be revived with its refresh cookie.
        const rotation = await SessionService.rotateSession(refreshToken, enc_token, enc_ref_token);
        if (rotation.status === 'grace') {
            // Another tab already rotated this token a moment ago: hand back
            // the session's current pair instead of logging the user out.
            enc_token = rotation.session.sessionToken;
            enc_ref_token = rotation.session.refreshToken;
        } else if (rotation.status !== 'rotated') {
            clearAuthCookies(res);
            return res.status(401).json({
                status: false,
                message: "Your session has expired or was terminated. Please login again.",
                code: "SESSION_EXPIRED",
                shouldLogout: true,
                skipTokenRefresh: true
            });
        }

        await model.updateOne({
            _id: user.id
        }, {
            token: enc_token,
            ref_token: enc_ref_token
        });

        // Store the new tokens in secure httpOnly cookies. They are not put in
        // the response body, so page scripts never see them.
        setAuthCookie(res, enc_token);
        setRefreshCookie(res, enc_ref_token);

        res.json({
            status: true,
            message: 'Token refreshed successfully'
        });
    } catch (err) {
        console.error('❌ Refresh token verification failed:', err.message);
        try {
            await UserSession.updateOne(
                { refreshToken, isActive: true },
                { $set: { isActive: false, revokedAt: new Date(), revokeReason: 'REFRESH_TOKEN_INVALID' } }
            );
        } catch (sessionError) {
            console.error('Warning: Failed to deactivate session on refresh failure:', sessionError.message);
        }
        return res.status(403).json({
            status: false,
            message: 'Invalid or expired refresh token',
            code: 'REFRESH_TOKEN_INVALID'
        });
    }

}

module.exports.login1 = async (req, res) => {
    try {
        // Get user input
        const {
            email,
            password
        } = req.body;

        // Validate user input
        if (!(email && password)) {
            res.status(400).send("All input is required");
        }
        // Validate if user exist in our database

        const user = await Users.findOne({
            email: email
        }, {
            first_name: 1,
            last_name: 1,
            email: 1,
            role: 1,
            password: 1,
            site_id: 1
        });
        if (user && (await bcrypt.compare(password, user.password))) {
            // Create token
            const token = jwt.sign({
                user_id: user._id,
                email
            },
                config.JWT_KEY, {
                expiresIn: "2h",
            }
            );
            // save user token
            user.password = '';
            user.token = encrypt(token);
            Users.findByIdAndUpdate(user._id, {
                token: user.token
            },
                function (err, docs) {
                    if (err) {
                        console.error('Error updating user token:', err);
                    }
                });
            res.session = {
                n: 'n'
            }
            req.session.user = {
                'id': 123
            };
            res.status(200).json(user);
        } else {
            res.status(400).send("Invalid Credentials");
        }
    } catch (err) { //NOSONAR
        console.error('Error in login1:', err);
        res.status(500).send({ status: false, message: 'An error occurred' });
    }
}

// Generate access token
function generateAccessToken(user) {
    return jwt.sign({
        id: user.id,
        first_name: user.first_name || user.name,
        email: user.email,
        role: user.role
    }, config.JWT_KEY, {
        expiresIn: '1h'
    });
}

// Generate refresh token
function generateRefreshToken(user) {
    return jwt.sign({
        id: user.id,
        first_name: user.first_name || user.name,
        email: user.email,
        role: user.role
    }, config.JWT_KEY, {
        expiresIn: '1h'
    });
}


/**
 * Look up a live (unexpired) reset record by the token from the link.
 * Returns null for malformed, unknown or expired tokens.
 */
async function findLiveResetRecord(model, token) {
    if (!isWellFormedResetToken(token)) return null;
    return model.findOne({
        token: hashResetToken(token),
        expiresAt: { $gt: new Date() }
    });
}

/** GET /api/auth/update/password/verify/:id — :id is the link token. */
module.exports.verifyPasswordLink = async (req, res) => {
    try {
        const record = await findLiveResetRecord(user_reset_password, req.params.id);
        if (!record) {
            return res.send({ status: false, message: "Invalid or expired password reset link" });
        }
        return res.send({ status: true });
    } catch (e) { // NOSONAR
        return res.send({ status: false, message: "Invalid or expired password reset link" });
    }
}

/**
 * GET /api/auth/update/merchantpassword/verify/:id — :id is the link token.
 * Never returns the merchant record (it used to return the password hash).
 */
module.exports.verifyMerchantPasswordLink = async (req, res) => {
    try {
        const record = await findLiveResetRecord(merchant_reset_password, req.params.id);
        return res.send({ status: !!record });
    } catch (e) { // NOSONAR
        return res.send({ status: false });
    }
}

// Function to hash password
async function hashPassword(password) {

    const salt = await bcrypt.genSalt(SALT_WORK_FACTOR);
    const hash = await bcrypt.hash(password, salt);
    return hash;
}
// Function to check password against last 4 hashed passwords
async function checkPasswordHistory(password, email) {

    const user = await passwordHistory.findOne({
        "email": email
    });


    const PasswordHistory = user && Array.isArray(user.passwords) ? user.passwords.slice(-5) : [];
    for (const hashedPassword of PasswordHistory) {
        const match = await bcrypt.compare(password, hashedPassword);
        if (match) {
            return false; // Password is in history, deny access
        }
    }

    return true; // Password is not in history, allow access
}
// Function to check password against last 4 hashed passwords for merchants
async function checkMrtPasswordHistory(password, email) {

    const merchant = await mrtPasswordHistory.findOne({
        "email": email
    });


    const PasswordHistory = merchant && Array.isArray(merchant.passwords) ? merchant.passwords.slice(-4) : [];
    for (const hashedPassword of PasswordHistory) {
        const match = await bcrypt.compare(password, hashedPassword);
        if (match) {
            return false; // Password is in history, deny access
        }
    }

    return true; // Password is not in history, allow access
}
// Function to update password history
async function updatePasswordHistory(email, hashedPassword) {
    const user = await passwordHistory.findOne({
        "email": email
    });

    if (!user) {
        await passwordHistory({ email, passwords: [hashedPassword] }).save();
        return true;
    }

    user.email = email;
    if (!user.passwords) {
        user.passwords = [];
    }
    user.passwords.push(hashedPassword);

    await passwordHistory.updateOne({
        email: user.email
    }, {
        passwords: user.passwords
    });
    return true;


}
// Function to update merchant password history
async function updateMrtPasswordHistory(email, hashedPassword) {
    try {


        let merchant = {};

        merchant = await mrtPasswordHistory.findOne({
            "email": email
        });


        if (merchant != null) {

            merchant.email = email;
            if (!merchant.passwords) {
                merchant.passwords = [];
            }
            merchant.passwords.push(hashedPassword);


            await mrtPasswordHistory.updateOne({
                email: merchant.email
            }, {
                passwords: merchant.passwords
            });
            return true;

        } else {
            merchant = {
                email: '',
                passwords: []
            };

            let mrt_password = [];
            mrt_password.push(hashedPassword);

            merchant.email = email;
            merchant.passwords = mrt_password; // Add hashed password to history

            await mrtPasswordHistory(merchant).save();

            return true;

        }
    } catch (e) { //NOSONAR
        console.error('Error updating merchant password history:', e);
        return false;
    }

}

module.exports.changePasswordLink = async (req, res) => { // NOSONAR
    try {

        // Always the logged-in user from the verified JWT. The body `id` is
        // ignored so one user cannot target another user's account.
        const userId = req.user && req.user.id;

        if (!userId) {
            return res.send({
                status: false,
                msg: 'User ID not found'
            });
        }

        const nreq = await Users.findById({
            _id: userId
        });

        if (!nreq) {
            return res.send({
                status: false,
                msg: 'User not found'
            });
        }

        let password_status = typeof req.body.currentPassword === 'string'
            && await bcrypt.compare(req.body.currentPassword, nreq.password);

        if (password_status == true) { // NOSONAR

            if (nreq) {
                if (!req.body.password || req.body.password !== req.body.confirmpassword) {
                    return res.send({
                        status: false,
                        msg: "Passwords do not match"
                    });
                }
                {


                    const hashedPassword = await hashPassword(req.body.password);

                    const allowed = await checkPasswordHistory(req.body.password, nreq.email);
                    const invalidPassword = validatePassword(req.body.password, [nreq.name, nreq.email]);

                    if (invalidPassword.valid == false) {
                        res.send({
                            status: false,
                            msg: invalidPassword.message
                        })
                        return;
                    }

                    if (!allowed) {
                        res.send({
                            status: false,
                            msg: 'Password must be different from the last 5 passwords used'
                        })
                    } else {

                        await updatePasswordHistory(nreq.email, hashedPassword);

                        // Fetch complete user data to get name and role for activity logging
                        const completeUserData = await Users.findOne(
                            { email: nreq.email },
                            { _id: 1, name: 1, first_name: 1, role: 1, email: 1 }
                        );

                        // Same expiry policy for every role, counted from now.
                        const passwordExpiration = newPasswordExpiry();

                        await Users.updateOne({ 
                            email: nreq.email
                        }, {
                            password: hashedPassword,
                            passwordExpiration: passwordExpiration
                        });

                        // Log password change activity with complete user information
                        try {
                            const userRole = completeUserData && completeUserData.role ? completeUserData.role : (req.user?.role || "Admin");
                            await AdminLogs.addLogs({
                                req: req,
                                module_name: 'Admin Users',
                                module_label: 'Admin Users',
                                action: 'Update',
                                action_description: `Changed password for user ${nreq.email}`,
                                created_by: completeUserData ? completeUserData._id : (req.user?.id || userId || ""),
                                created_by_name: completeUserData ? (completeUserData.name || completeUserData.first_name || completeUserData.email) : (req.user?.first_name || nreq.email),
                                user_role: userRole,
                                status: 'Success',
                                new_data: {
                                    action: 'Password Changed',
                                    user_email: nreq.email,
                                    timestamp: new Date().toISOString(),
                                    password_expiration: passwordExpiration.toISOString()
                                }
                            });
                        } catch (logErr) {
                            console.error("Password change activity log failed:", logErr.message);
                        }


                        // Log out every other session for this user (a stolen
                        // session must not survive a password change). The
                        // session making this request stays active.
                        try {
                            const UserSession = require("../models/user_session");
                            const currentToken = getAuthCookie(req);
                            const current = currentToken
                                ? await UserSession.findOne({ sessionToken: currentToken, isActive: true }, { _id: 1 })
                                : null;
                            await SessionService.revokeActiveSessions(
                                nreq._id.toString(),
                                'PASSWORD_CHANGED',
                                current && current._id
                            );
                        } catch (revokeErr) {
                            console.error("Revoking other sessions after password change failed:", revokeErr.message);
                        }

                        res.send({
                            status: true,
                            msg: "Password changed successfully"
                        })
                        // After the response, so the email never delays or fails the change.
                        await sendPasswordChangedAlert(completeUserData || nreq, req, 'change');

                    }

                }
            } else {
                res.send({
                    status: false,
                    msg: 'Invalid request'
                });
            }

        } else {
            res.send({
                status: false,
                msg: "Current Password is Incorrect"
            })
        }

    } catch (e) { //NOSONAR
        console.error("Error in changePasswordLink:", e);
        res.send({
            status: false,
            msg: 'Invalid request'
        });
    }
}
/**
 * POST /api/auth/update/forgotpassword  { id: <link token>, password, confirmpassword }
 *
 * The link token is single-use: it is claimed atomically after the new
 * password passes validation, so a weak password can be retried but the same
 * link can never set the password twice. All sessions are revoked afterwards.
 */
module.exports.changeForgotPasswordLink = async (req, res) => { // NOSONAR
    try {
        const token = req.body && req.body.id;
        const nreq = await findLiveResetRecord(user_reset_password, token);
        if (!nreq) {
            return res.error("Invalid or expired password reset link");
        }

        const password = req.body.password;
        if (typeof password !== 'string' || !password || password !== req.body.confirmpassword) {
            return res.send({ msg: "Passwords do not match" });
        }

        const account = await Users.findOne({ email: nreq.email }, { name: 1 });
        const invalidPassword = validatePassword(password, [account?.name, nreq.email]);
        if (invalidPassword.valid == false) {
            return res.send({ msg: invalidPassword.message });
        }

        const allowed = await checkPasswordHistory(password, nreq.email);
        if (!allowed) {
            return res.send({ msg: 'Password must be different from the last 5 passwords used' });
        }

        // Claim the link. Only the first concurrent request gets the record.
        const claimed = await user_reset_password.findOneAndDelete({
            _id: nreq._id,
            token: nreq.token,
            expiresAt: { $gt: new Date() }
        });
        if (!claimed) {
            return res.error("Invalid or expired password reset link");
        }

        const hashedPassword = await hashPassword(password);
        await updatePasswordHistory(nreq.email, hashedPassword);

        // Fetch complete user data including name, role, and _id for activity logging
        let userrole = await Users.findOne(
            { email: nreq.email },
            { role: 1, name: 1, first_name: 1, _id: 1, email: 1 }
        )

        // Same expiry policy for every role, counted from now.
        const passwordExpiration = newPasswordExpiry();

        await Users.updateOne({
            email: nreq.email
        }, {
            password: hashedPassword,
            passwordExpiration: passwordExpiration
        });

        // Log password reset activity with complete user information
        try {
            await AdminLogs.addLogs({
                req: req,
                module_name: 'Admin Users',
                module_label: 'Admin Users',
                action: 'Update',
                action_description: `Reset password for user ${nreq.email} via forgot password link`,
                created_by: userrole ? userrole._id : "",
                created_by_name: userrole ? (userrole.name || userrole.first_name || userrole.email) : nreq.email,
                user_role: userrole ? userrole.role : "User",
                status: 'Success',
                new_data: {
                    action: 'Password Reset via Forgot Password',
                    user_email: nreq.email,
                    timestamp: new Date().toISOString(),
                    password_expiration: passwordExpiration.toISOString()
                }
            });
        } catch (logErr) {
            console.error("Password reset activity log failed:", logErr.message);
        }

        if (userrole && userrole._id) {
            await SessionService.deactivateAllUserSessions(userrole._id.toString());
        }

        res.success(null, "Password changed successfully");
        // After the response, so the email never delays or fails the reset.
        await sendPasswordChangedAlert(userrole || { email: nreq.email }, req, 'reset');
        return;
    } catch (e) {  //NOSONAR
        return res.error("An error occurred while resetting your password. Please try again.");
    }
}

/**
 * POST /api/auth/update/merchantpassword  { id: <link token>, password, confirmpassword }
 *
 * Sets a merchant's password from the set-password link emailed on approval.
 * Requires a live, single-use link token (it used to accept the merchant's
 * database id alone, with no expiry). Enforces the password policy and the
 * last-4 history check.
 */
module.exports.changeMerchantPasswordLink = async (req, res) => {
    const INVALID_LINK = { status: false, msg: 'Invalid or expired link' };
    try {
        const record = await findLiveResetRecord(merchant_reset_password, req.body && req.body.id);
        if (!record) {
            return res.send(INVALID_LINK);
        }

        const password = req.body.password;
        if (typeof password !== 'string' || !password || password !== req.body.confirmpassword) {
            return res.send({ status: false, msg: 'Passwords do not match' });
        }

        const account = await merchant_login.findOne({ email: record.email }, { name: 1, last_name: 1 });
        const invalidPassword = validatePassword(password, [account?.name, account?.last_name, record.email]);
        if (invalidPassword.valid == false) {
            return res.send({ status: false, msg: invalidPassword.message });
        }

        const allowed = await checkMrtPasswordHistory(password, record.email);
        if (!allowed) {
            return res.send({ status: false, msg: 'Password must be different from the last 4 passwords used' });
        }

        const claimed = await merchant_reset_password.findOneAndDelete({
            _id: record._id,
            token: record.token,
            expiresAt: { $gt: new Date() }
        });
        if (!claimed) {
            return res.send(INVALID_LINK);
        }

        const hashedPassword = await hashPassword(password);
        await updateMrtPasswordHistory(record.email, hashedPassword);
        await merchant_login.updateOne({
            email: record.email
        }, {
            password: hashedPassword,
            passwordExpiration: newPasswordExpiry()
        });

        return res.send({
            status: true,
            msg: "Password changed successfully"
        })
    } catch (e) { //NOSONAR
        return res.send({
            status: false,
            msg: 'Invalid request'
        })
    }
}
module.exports.resetLink = async (req, res) => {
    try {
        const emailId = req.params.id;
        const resetLinkCount = Number(config.reset_link_count) || 3;
        const resetLinkTimeLimitMinutes = Number(config.reset_link_time_limit_minutes) || 15;
        const resetLinkExpiryMinutes = Number(config.reset_link_expiry_minutes) || 15;
        const now = new Date();

        let resetRecord = await user_reset_password.findOne({ email: emailId });

        if (resetRecord && resetRecord.expiryAt) {
            const lockEndTime = new Date(
                resetRecord.expiryAt.getTime() + resetLinkTimeLimitMinutes * 60 * 1000
            );

            if (now >= lockEndTime) {
                await user_reset_password.deleteOne({ email: emailId });
                resetRecord = null;
            } else {
                const remainingMinutes = Math.max(
                    1,
                    Math.ceil((lockEndTime.getTime() - now.getTime()) / (60 * 1000))
                );
                return res.send({
                    status: false,
                    msg: `Too many reset link requests. Please try again after ${remainingMinutes} minute(s).`
                });
            }
        }

        if (resetRecord && Number(resetRecord.count || 0) >= resetLinkCount) {
            await user_reset_password.updateOne(
                { email: emailId, expiryAt: null },
                { $set: { expiryAt: now } }
            );
            return res.send({
                status: false,
                msg: `Too many reset link requests. Please try again after ${resetLinkTimeLimitMinutes} minute(s).`
            });
        }

        // Option 1 (backend-only): only one active reset link at a time.
        // If the existing link is still valid, do not issue a new one.
        if (resetRecord && resetRecord.expiresAt && resetRecord.expiresAt > now) {
            const remainingMinutes = Math.max(
                1,
                Math.ceil((resetRecord.expiresAt.getTime() - now.getTime()) / (60 * 1000))
            );
            return res.send({
                status: false,
                msg: `Reset link already sent. Please try again after ${remainingMinutes} minute(s).`
            });
        }

        // If an old record exists but is expired (or missing expiresAt), delete it so the next
        // reset link gets a new _id and the previously emailed link can't become valid again.
        if (resetRecord) {
            await user_reset_password.deleteOne({ email: emailId });
            resetRecord = null;
        }

        const { token: resetToken, tokenHash } = generateResetToken();
        let user = await Users.findOne({ email: emailId });
        
        // Security: Always return the same generic message regardless of whether the email exists
        // This prevents user enumeration attacks
        const GENERIC_SUCCESS_MESSAGE = 'If the account exists, password reset instructions have been sent to the registered email address.';
        
        if (!user) {
            // Email not found - return generic success message without sending email
            return res.success({}, GENERIC_SUCCESS_MESSAGE);
        }

        const expiresAt = new Date(now.getTime() + resetLinkExpiryMinutes * 60 * 1000);
        const createdNewRecord = true;
        const nreq = await new user_reset_password({ // NOSONAR
            email: emailId,
            token: tokenHash,
            expiresAt,
            count: 0,
            expiryAt: null
        }).save();

        // Send email using axios
        try {
            await axios.post(
                config.email_location + '/api/sendmail',
                {
                    tempcode: "RESETLINK_EMAIL",
                    email_to: user.email,
                    data: {
                        username: user.name,
                        configlocation: config.location + `/auth/reset-password/` + resetToken
                    }
                },
                {
                    headers: { 'Content-Type': 'application/json' }
                }
            );

            if (createdNewRecord) {
                await user_reset_password.updateOne(
                    { email: emailId },
                    { $set: { count: 1 } }
                );
            } else {
                await user_reset_password.updateOne(
                    { email: emailId },
                    { $inc: { count: 1 } }
                );
            }
            // Return generic success message (same as unregistered email case)
            res.success({}, GENERIC_SUCCESS_MESSAGE);
        } catch (error) { //NOSONAR
            // Even on email send failure, return generic success message to prevent enumeration
            await user_reset_password.deleteOne({ email: emailId });
            res.success({}, GENERIC_SUCCESS_MESSAGE);
        }
    } catch (err) {  //NOSONAR
        res.send({ status: false, msg: 'Duplicate request' });
    }
}
module.exports.getAccessList = async (req, res) => {
    try {
        // Build the full sidebar structure from permission_master (same shape as the old acccess.side())
        const rows = await PermissionMaster.find({ panel: 'admin', status: true }).sort({ order: 1, label: 1 }).lean();
        const uniqueRows = dedupePermissionRows(rows);
        const parentRows = uniqueRows.filter(r => !r.parentId);
        const result = parentRows.map(parent => ({
            label: parent.label,
            icon: parent.icon || '',
            expanded: false,
            children: uniqueRows
                .filter(r => r.parentId === parent.pageId)
                .map(child => ({
                    label: child.label,
                    hideLine: true,
                    hideArrow: true,
                    route: child.route || '',
                    expanded: false,
                    access: child.access || [],
                    svg: child.svg || ''
                }))
        }));
        res.send(result);
    } catch (error) { //NOSONAR
        console.error('Error getting access list:', error);
        res.sendStatus(500);
    }
}

const PermissionMaster = require('../models/permission_master');

module.exports.getMerchantAccessList = async (req, res) => {
    try {
        // Read merchant routing pages from the permission_master table and
        // rebuild the original nested { id, title, page, icon, submenu:[...] } shape.
        const rows = await PermissionMaster.find({ panel: 'merchant', status: true }).sort({ order: 1, label: 1 }).lean();

        // Fallback to the hardcoded definition until the table has been seeded.
        if (!rows || rows.length === 0) {
            return res.status(200).json(await merchantaccess.menus());
        }

        const uniqueRows = dedupePermissionRows(rows);
        const tops = uniqueRows.filter(r => !r.parentId);
        const accessList = tops.map((top, parentIdx) => {
            const node = { id: top.pageId, title: top.label, page: top.route || '', icon: top.icon || '', order: top.order ?? parentIdx };
            const subs = uniqueRows.filter(r => r.parentId === top.pageId);
            if (subs.length) {
                node.submenu = subs.map((s, childIdx) => ({ id: s.pageId, title: s.label, page: s.route || '', icon: s.icon || '', order: s.order ?? childIdx }));
            }
            return node;
        });

        res.status(200).json(accessList);
    } catch (error) {  //NOSONAR
        res.status(500).json({
            status: false,
            message: 'Failed to get access list',
            error: error.message
        });
    }
};

module.exports.getRolesList = async (req, res) => {
    try {
        // Read ALL routing pages from permission_master (admin panel only, active)
        const rows = await PermissionMaster.find({ panel: 'admin', status: true }).sort({ order: 1, label: 1 }).lean();

        if (rows.filter(r => r.parentId).length > 0) {
        }

        // Group by parentId to build hierarchy (de-duplicated by parent + title)
        const uniqueRows = dedupePermissionRows(rows);
        const parentRows = uniqueRows.filter(r => !r.parentId);
        const childRows = uniqueRows.filter(r => r.parentId);

        const role_result = [];

        for (const parent of parentRows) {
            const children = childRows
                .filter(c => c.parentId === parent.pageId)
                .map(c => ({
                    title: c.label,
                    svg: c.svg || '',
                    access: (c.access && c.access.length > 0) ? c.access : ['View'],
                    route: c.route || '',
                    order: c.order || 0,
                    icon: c.icon || '',
                    pageId: c.pageId || '',
                    parentId: c.parentId || null,
                    panel: c.panel || 'admin',
                    isParent: false
                }));

            role_result.push({
                title: parent.label,
                svg: parent.svg || '',
                access: (parent.access && parent.access.length > 0) ? parent.access : ['View'],
                route: parent.route || '',
                order: parent.order || 0,
                icon: parent.icon || '',
                pageId: parent.pageId || '',
                parentId: null,
                panel: parent.panel || 'admin',
                isParent: true,
                children
            });
        }

        // Add orphan children as standalone items
        const knownParentIds = new Set(parentRows.map(p => p.pageId));
        const orphans = childRows.filter(c => !knownParentIds.has(c.parentId));
        for (const orphan of orphans) {
            role_result.push({
                title: orphan.label,
                svg: orphan.svg || '',
                access: (orphan.access && orphan.access.length > 0) ? orphan.access : ['View'],
                route: orphan.route || '',
                order: orphan.order || 0,
                icon: orphan.icon || '',
                pageId: orphan.pageId || '',
                parentId: orphan.parentId || null,
                panel: orphan.panel || 'admin',
                isParent: false,
                children: []
            });
        }

        res.status(200).json(role_result);
    } catch (err) { //NOSONAR
        res.status(500).json({ status: false, message: 'Failed to get roles list' })
    }
}

/**
 * Get active sessions for the logged-in user
 */
module.exports.getActiveSessions = async (req, res) => {
    try {
        const userId = req.user.id;

        const sessions = await SessionService.getActiveSessions(userId);
        const stats = await SessionService.getSessionStats(userId);

        res.status(200).json({
            status: true,
            data: {
                sessions: sessions,
                stats: stats
            }
        });
    } catch (error) {
        console.error("Error getting active sessions:", error);
        res.status(500).json({
            status: false,
            message: "Failed to retrieve active sessions"
        });
    }
};

/**
 * Revoke a specific session
 */
module.exports.revokeSession = async (req, res) => {
    try {
        const sessionId = req.params.sessionId;
        const UserSession = require("../models/user_session");

        // Find the session and verify it belongs to the user
        const session = await UserSession.findOne({
            _id: sessionId,
            userId: req.user.id
        });

        if (!session) {
            return res.status(404).json({
                status: false,
                message: "Session not found"
            });
        }

        // Deactivate the session
        await SessionService.deactivateSession(session.sessionToken);

        res.status(200).json({
            status: true,
            message: "Session revoked successfully"
        });
    } catch (error) {
        console.error("Error revoking session:", error);
        res.status(500).json({
            status: false,
            message: "Failed to revoke session"
        });
    }
};

/**
 * Revoke all sessions except current one
 */
module.exports.revokeAllSessions = async (req, res) => {
    try {
        const userId = req.user.id;
        const currentToken = require("../utils/cookieManager").getAuthCookie(req);
        const UserSession = require("../models/user_session");

        // Deactivate all sessions except the current one
        await UserSession.updateMany(
            {
                userId: userId,
                sessionToken: { $ne: currentToken },
                isActive: true
            },
            { $set: { isActive: false } }
        );

        res.status(200).json({
            status: true,
            message: "All other sessions have been revoked"
        });
    } catch (error) {
        console.error("Error revoking all sessions:", error);
        res.status(500).json({
            status: false,
            message: "Failed to revoke sessions"
        });
    }
};


/**
 *
 * @param {String} email        Recipient (account owner)
 * @param {Object} req          Express request (for IP / time)
 * @param {Object} userAgent    Parsed user-agent of the new device
 * @param {String} ownerName    Account owner's full name (for the greeting)
 */
async function sendSingleActiveSessionMail(email, req, userAgent, ownerName) {
    try {
        if (!email) return { status: false };

        // First name for the "Hi {{firstName}}," greeting. Falls back to the
        // local part of the email when no name is available.
        const firstName = (ownerName && String(ownerName).trim().split(/\s+/)[0])
            || String(email).split('@')[0];

        const clean = (v) => (v && v !== 'Other' && String(v).trim() !== '') ? v : 'Unknown';
        const browser = clean(userAgent?.name);
        const os = clean(userAgent?.os);
        const deviceFamily = clean(userAgent?.device);
        const device = deviceFamily !== 'Unknown'
            ? deviceFamily
            : (os !== 'Unknown' ? `${os} PC` : 'Unknown');

        // Best-effort client IP; strip IPv4-mapped IPv6 prefix.
        const forwarded = req.headers?.['x-forwarded-for'];
        let ipAddress = (forwarded ? String(forwarded).split(',')[0].trim() : '')
            || req.ip
            || req.connection?.remoteAddress
            || 'Unknown';
        ipAddress = ipAddress.replace(/^::ffff:/i, '');

        const loginTime = new Date().toLocaleString('en-US', {
            day: '2-digit', month: 'short', year: 'numeric',
            hour: '2-digit', minute: '2-digit', hour12: true
        });

        await axios.post(
            config.email_location + '/api/sendmail',
            {
                tempcode: "SINGLE-ACTIVE-SESSION",
                email_to: email,
                data: {
                    // {{firstName}} drives the greeting in the template.
                    firstName,
                    name: firstName,
                    email,
                    loginTime,
                    device,
                    browser,
                    os,
                    operatingSystem: os,
                    ipAddress,
                    maskedIp: ipAddress,
                    previousSession: 'Logged out',
                    // The email service now uses this when provided, falling back
                    // to site_config.name only if omitted.
                    APPLICATION_NAME: 'PayFlow Admin'
                }
            },
            {
                headers: { 'Content-Type': 'application/json' }
            }
        );
        return { status: true };
    } catch (error) {  //NOSONAR
        console.error('sendSingleActiveSessionMail failed:', error.message);
        return { status: false };
    }
}