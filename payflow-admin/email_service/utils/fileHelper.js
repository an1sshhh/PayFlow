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

/**
 * Clean up all files in reports directory
 */
function cleanupReportsDirectory() {
    const reportsDir = getReportsDirectory();
    try {
        if (fs.existsSync(reportsDir)) {
            const files = fs.readdirSync(reportsDir);
            files.forEach(file => {
                const filePath = path.join(reportsDir, file);
                try {
                    fs.unlinkSync(filePath);
                } catch (err) {
                    console.error(`Error deleting file ${filePath}:`, err);
                }
            });
        }
    } catch (err) {
        console.error('Error cleaning up reports directory:', err);
    }
}

module.exports = {
    getReportsDirectory,
    ensureReportsDirectory,
    cleanupReportsDirectory
};
