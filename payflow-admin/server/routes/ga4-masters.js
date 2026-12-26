let express = require('express');
let router = express.Router();
const verifyToken = require("../middleware/auth");
const { resEncrypt, reqDecrypt } = require("../middleware/crypt");
const { list, create, update, remove } = require("../controllers/ga4-masters.controller");

router.get("/", verifyToken, resEncrypt, reqDecrypt, list);
router.post("/", verifyToken, resEncrypt, reqDecrypt, create);
router.put("/:id", verifyToken, resEncrypt, reqDecrypt, update);
router.delete("/:id", verifyToken, resEncrypt, reqDecrypt, remove);

module.exports = router;
