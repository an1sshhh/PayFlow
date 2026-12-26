
let mongoose = require('mongoose');
const site_config = require("../models/site_config");
const { readUploadedFileBuffer, isValidImageSignature } = require("../utils/imageUpload");

// Raster only: an SVG can carry script (VAPT 4.1, stored XSS via file upload).
const UPLOAD_TYPES = ['image/png', 'image/jpeg'];

// Served without login. Stored files may predate the upload check (including
// SVG logos), so the sandbox CSP stops any script when the URL is opened
// directly, while <img> still renders the picture.
function sendImage(res, image) {
    const type = String(image.contentType || '');
    res.writeHead(200, {
        'Content-Type': type.startsWith('image/') ? type : 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox"
    });
    res.end(image.data, 'binary');
}


module.exports.readLogoimage = async function(req, res) {
    const file = await site_config.findOne();
    if (file?.logo) {
        sendImage(res, file.logo);
    } else {
        res.send('');
    }
};

module.exports.readFeviconimage = async function(req, res) {
    const file = await site_config.findOne();
    if (file?.fevicon) {
        sendImage(res, file.fevicon);
    } else {
        res.send('');
    }
};

module.exports.get_config = async function(req, res) {
    const site = await site_config.findOne({}, { name: 1, desc: 1 });
    res.send(site);
};

/** The upload as a storable image, or null. The type comes from the file's bytes. */
async function processFile(file) {
    const data = await readUploadedFileBuffer(file);
    const contentType = data && UPLOAD_TYPES.find(type => isValidImageSignature(data, type));
    if (!contentType) return null;
    return { data, contentType, size: data.length, encoding: file.encoding };
}

module.exports.save_config = async function(req, res) {
    try {
        const site = await site_config.findOne();
        const data = { name: req.body.name, desc: req.body.desc };
        if (req.files?.logo) {
            const logo = await processFile(req.files.logo);
            if (!logo) return res.error('Logo must be a PNG or JPEG image', 400);
            data.logo = logo;
        }
        if (req.files?.fevicon) {
            const fevicon = await processFile(req.files.fevicon);
            if (!fevicon) return res.error('Favicon must be a PNG or JPEG image', 400);
            data.fevicon = fevicon;
        }
        let result;
        if (site) {
            result = await site_config.updateOne({ _id: site._id }, { $set: data });
        } else {
            result = await new site_config(data).save();
        }
        res.success(result);
    } catch (error) {
        console.error("Error saving site config:", error);
        const errorResponse = {
            success: false,
            message: 'Failed to save site configuration',
            error: error.message
        };
        res.status(500).json(errorResponse);
    }
};
