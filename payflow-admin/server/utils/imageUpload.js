'use strict';

const fs = require('fs');

// Read the full uploaded file buffer regardless of the express-fileupload
// config (in-memory data vs temp file via useTempFiles).
async function readUploadedFileBuffer(uploadedFile) {
    if (uploadedFile.data && uploadedFile.data.length > 0) {
        return Buffer.isBuffer(uploadedFile.data) ? uploadedFile.data : Buffer.from(uploadedFile.data);
    }
    if (uploadedFile.tempFilePath) {
        try {
            return fs.readFileSync(uploadedFile.tempFilePath);
        } catch (readErr) { //NOSONAR
            return null;
        }
    }
    return null;
}

// Verify the leading bytes of an uploaded image match its declared mimetype.
// Prevents MIME spoofing — arbitrary files renamed with an image extension would
// otherwise be stored and later served as an image.
function isValidImageSignature(data, mimetype) {
    if (!data || data.length < 12) return false;
    const bytes = data.slice(0, 12);

    if (mimetype === 'image/png') {
        return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47;
    }
    if (mimetype === 'image/jpeg') {
        return bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF;
    }
    if (mimetype === 'image/gif') {
        return bytes.toString('ascii', 0, 4) === 'GIF8';
    }
    if (mimetype === 'image/webp') {
        // RIFF .... WEBP
        return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
    }
    return false;
}

module.exports = { readUploadedFileBuffer, isValidImageSignature };
