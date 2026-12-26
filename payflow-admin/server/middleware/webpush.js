const webpush = require('web-push');

/**
 * Send a web push notification
 * @param {Object} params - { vapidKeys, subscription, payload, subject, ttl }
 * @returns {Promise}
 */
module.exports = function sendWebPush({
    vapidKeys,
    subscription,
    payload,
    subject = 'mailto:example_email@example.com',
    ttl = 60
}) {
    if (!vapidKeys || !subscription || !payload) {
        throw new Error('vapidKeys, subscription, and payload are required');
    }
    const options = {
        vapidDetails: {
            subject,
            publicKey: vapidKeys.publicKey,
            privateKey: vapidKeys.privateKey,
        },
        TTL: ttl,
    };
    return webpush.sendNotification(subscription, JSON.stringify(payload), options);
}