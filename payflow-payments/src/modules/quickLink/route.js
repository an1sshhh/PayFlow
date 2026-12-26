const { Router } = require('express');

const { viewquicklink, submitquicklink, confirmquicklink, utrpending } = require('./controller.js');

const router = Router();

router.get('/utrpending/:id', utrpending);

module.exports = router;
