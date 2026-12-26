const fs = require('fs');
const path = require('path');

/**
 * Get the reports directory path
 */
function getReportsDirectory() {
    return path.join(process.cwd(), 'routes', 'reports');
}

/**
 * Ensure reports directory exists
 */
function ensureReportsDirectory() {
    const reportsDir = getReportsDirectory();
    try {
        if (!fs.existsSync(reportsDir)) {
            fs.mkdirSync(reportsDir, { recursive: true });
        }
    } catch (err) {
        console.error('Error creating reports directory:', err);
    }
    return reportsDir;
}

module.exports = {
    getReportsDirectory,
    ensureReportsDirectory
};