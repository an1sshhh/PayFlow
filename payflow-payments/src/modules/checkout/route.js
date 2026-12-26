const { Router } = require('express');

const { getPublicKey } = require('./controller.js');

const router = Router();

// Browser-called and unauthenticated by design: it serves a PUBLIC key only.
// Do not add merchant-auth (mid/password) or IP-whitelist middleware here.
router.get('/checkout/public-key', getPublicKey);

module.exports = router;
