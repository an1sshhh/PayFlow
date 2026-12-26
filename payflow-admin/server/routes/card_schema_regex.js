const express = require('express');
const router = express.Router();

const controller = require('../controllers/card_schema_regex.controller');
const verifyToken = require('../middleware/auth');
const { resEncrypt, reqDecrypt } = require('../middleware/crypt');

// List card schema regex entries (paginated, filtered, sorted)
router.post('/list', verifyToken, resEncrypt, reqDecrypt, controller.list);

// Get all active card schema regex entries (for dropdowns)
router.get('/active', verifyToken, resEncrypt, reqDecrypt, controller.getActive);

// Get a single card schema regex by ID
router.get('/:id', verifyToken, resEncrypt, reqDecrypt, controller.getById);

// Create a new card schema regex entry
router.post('/create', verifyToken, resEncrypt, reqDecrypt, controller.create);

// Update an existing card schema regex entry
router.put('/:id', verifyToken, resEncrypt, reqDecrypt, controller.update);

// Soft delete a card schema regex entry
router.delete('/:id', verifyToken, resEncrypt, reqDecrypt, controller.remove);

module.exports = router;
