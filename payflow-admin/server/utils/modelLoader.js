'use strict';

/**
 * Safe loader for Mongoose models whose name arrives from a request.
 *
 * Many generic endpoints do `require("../models/" + req.body.model)`. Without
 * validation a caller can pass "../config" (or any "../" path) and make the
 * server load arbitrary modules. This loader only accepts a bare model file
 * name: letters, digits, "_" and "-", no dots or slashes.
 */
const MODEL_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

function loadModel(name) {
    if (typeof name !== 'string' || !MODEL_NAME_RE.test(name)) {
        const err = new Error('Invalid model name');
        err.status = 400;
        throw err;
    }
    // Credential / session collections are never served by name from a request.
    if (require('./modelPolicy').SECRET_MODELS.has(name)) {
        const err = new Error('Model not allowed');
        err.status = 403;
        throw err;
    }
    return require('../models/' + name);
}

/**
 * Load a model only if it is in the given allow-list. Use this on endpoints
 * that should expose a fixed set of collections.
 */
function loadAllowedModel(name, allowed) {
    if (!Array.isArray(allowed) || !allowed.includes(name)) {
        const err = new Error('Model not allowed');
        err.status = 400;
        throw err;
    }
    return loadModel(name);
}

module.exports = { loadModel, loadAllowedModel, MODEL_NAME_RE };
