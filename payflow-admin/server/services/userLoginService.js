const Users = require("../models/user_management");

/**
 * Rotates the last-login timestamps for an admin user on a successful login.
 *
 * previousLoginAt is set to whatever lastLoginAt currently holds (i.e. the
 * login before this one), and lastLoginAt is set to now. previousLoginAt is
 * the field ever shown in the UI — it reflects the login prior to the current
 * session, which is what lets a user notice an unrecognized login on their
 * account. Showing lastLoginAt instead would just show the user their own
 * current session's timestamp and defeat that purpose.
 *
 * Done as a single atomic aggregation-pipeline update (no read-then-write) so
 * the rotation can't race with a concurrent login. Requires Mongo 4.2+ for
 * $$NOW.
 *
 * This must NEVER throw and must NEVER be able to fail a login — it only
 * feeds a display field, so any error here is swallowed and logged.
 *
 * @param {String|mongoose.Types.ObjectId} userId
 */
async function stampSuccessfulLogin(userId) {
    try {
        await Users.updateOne(
            { _id: userId },
            [{ $set: { previousLoginAt: '$lastLoginAt', lastLoginAt: '$$NOW' } }]
        );
    } catch (error) {
        console.error("stampSuccessfulLogin failed:", error.message);
    }
}

module.exports = {
    stampSuccessfulLogin
};
