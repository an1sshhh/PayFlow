'use strict';

/**
 * Admin users (user_management) who may not sign in, get an OTP, refresh a
 * session or use any permission: soft-deleted (is_deleted) or suspended
 * (status === false). A missing status (older records) counts as active.
 *
 * is_deleted is checked on its own: a deleted user's status can be set back to
 * true (update endpoints, direct DB edits) without restoring them.
 */
const SUSPENDED_USER_MESSAGE = 'Your account is suspended. Please contact your administrator.';
const INACTIVE_USER_MESSAGE = 'Your account is not active. Please contact your administrator.';

function isAdminUserDeleted(user) {
    return !!user && user.is_deleted === true;
}

function isAdminUserInactive(user) {
    return !!user && (user.is_deleted === true || user.status === false);
}

/** Message for the sign-in screen: "not active" for deleted, "suspended" for suspended. */
function inactiveUserMessage(user) {
    return isAdminUserDeleted(user) ? INACTIVE_USER_MESSAGE : SUSPENDED_USER_MESSAGE;
}

module.exports = {
    isAdminUserInactive,
    isAdminUserDeleted,
    inactiveUserMessage,
    SUSPENDED_USER_MESSAGE,
    INACTIVE_USER_MESSAGE,
};
