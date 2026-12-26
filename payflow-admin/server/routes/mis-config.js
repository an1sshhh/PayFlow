const express = require("express");
const router = express.Router();
const verifyToken = require("../middleware/auth");
const { resEncrypt, reqDecrypt } = require("../middleware/crypt");
const { requireAccess } = require("../middleware/roleAccessCheck");
const controller = require("../controllers/mis-config.controller");

// Standard middleware chain: auth → encrypt response → decrypt request → access check → handler

// List MIS Configs with pagination and filters
router.post("/list", verifyToken, resEncrypt, reqDecrypt, requireAccess("MIS Configuration"), controller.list);

// Get single MIS Config by ID
router.get("/:id", verifyToken, resEncrypt, reqDecrypt, requireAccess("MIS Configuration"), controller.getById);

// Create new MIS Config
router.post("/create", verifyToken, resEncrypt, reqDecrypt, requireAccess("MIS Configuration"), controller.create);

// Update MIS Config
router.put("/:id", verifyToken, resEncrypt, reqDecrypt, requireAccess("MIS Configuration"), controller.update);

// Delete MIS Config (soft delete)
router.delete("/:id", verifyToken, resEncrypt, reqDecrypt, requireAccess("MIS Configuration"), controller.delete);

// Copy MIS Config (duplicate)
router.post("/copy/:id", verifyToken, resEncrypt, reqDecrypt, requireAccess("MIS Configuration"), controller.copy);

// Get reference data for form dropdowns
router.get("/reference/all", verifyToken, resEncrypt, reqDecrypt, requireAccess("MIS Configuration"), controller.getReferenceData);

module.exports = router;
