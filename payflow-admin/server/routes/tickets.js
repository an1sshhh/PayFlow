let express = require('express');
let router = express.Router();
const ticketController = require("../controllers/tickets.controller")
const verifyToken = require("../middleware/auth")
const {resEncrypt,reqDecrypt} = require("../middleware/crypt");

router.post('/create/:model',verifyToken,resEncrypt,reqDecrypt,ticketController.create);
router.post('/find/data/byticket',verifyToken,resEncrypt,reqDecrypt,ticketController.findByTicket);

module.exports = router;    