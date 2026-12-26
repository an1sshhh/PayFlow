/**
 * ga4MasterService.js
 *
 * Placeholder service for merchant ga4Tags configuration.
 * Passes the raw merchant config through unchanged — the JSON-string
 * parameter expansion happens at dispatch time in the client-side ga4.js.
 *
 * @param {Array} merchantGa4Tags  — Raw ga4Tags array from the merchant document
 * @returns {Array}                 — Same array, unchanged
 */
function buildGa4Tags(merchantGa4Tags) {
    return Array.isArray(merchantGa4Tags) ? merchantGa4Tags : [];
}

module.exports = {
    buildGa4Tags,
};
