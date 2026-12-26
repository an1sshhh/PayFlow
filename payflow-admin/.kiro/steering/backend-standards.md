---
inclusion: fileMatch
fileMatchPattern: "server/**"
---

# Backend Development Standards — VMS Admin Panel (Node.js/Express)

## Architecture Overview

```
server/
├── routes/          # Route definitions (thin — only defines endpoints & middleware chain)
├── controllers/     # Request handlers (validates input, calls services, sends response)
├── services/        # Business logic (core logic, DB calls, external integrations)
├── models/          # Mongoose schemas & models (data shape + indexes + methods)
├── middleware/      # Cross-cutting concerns (auth, crypt, rate-limit, response handler)
├── core/            # ApiError, ApiResponse — standardized error/response classes
├── shared/          # Shared utilities used across the app
├── utils/           # Helper functions (pure, stateless)
├── types/           # TypeScript/JSDoc type definitions & enums
├── database/        # DB connection config
├── scripts/         # One-off migration/seed scripts
├── tests/           # Vitest test files
└── config.js        # Environment-based configuration
```

---

## SOLID Principles — Applied to This Project

### 1. Single Responsibility Principle (SRP)
Each layer has ONE job:
- **Route** → Define URL path + middleware chain (auth, encrypt, decrypt)
- **Controller** → Validate input, call service, format response
- **Service** → Business logic, DB queries, data transformations
- **Model** → Schema definition, indexes, instance methods, virtuals

```javascript
// ❌ WRONG: Controller doing everything
module.exports.getOrders = async (req, res) => {
  const orders = await OrderModel.find({ merchant_id: req.user.id }).sort({ createdAt: -1 });
  const formatted = orders.map(o => ({ ...o, amount: o.amount / 100 }));
  res.json({ status: true, data: formatted });
};

// ✅ CORRECT: Controller delegates to service
module.exports.getOrders = async (req, res) => {
  try {
    const { page, limit, filters } = req.body;
    const result = await orderService.getOrders(req.user.id, { page, limit, filters });
    return res.success(result.data, 'Orders fetched', result.pagination);
  } catch (error) {
    return res.internalError('Failed to fetch orders', { details: error.message });
  }
};
```

### 2. Open/Closed Principle (OCP)
- Use middleware chains that can be extended without modifying existing code
- Use configuration-driven features (e.g., encryption toggle via config)

### 3. Liskov Substitution Principle (LSP)
- All services that return paginated data follow the same interface
- All error responses follow `ApiError` format

### 4. Interface Segregation Principle (ISP)
- Don't create fat controllers with 50 methods — split into domain-specific controllers
- Each route file handles ONE resource/domain

### 5. Dependency Inversion Principle (DIP)
- Controllers depend on service abstractions, not direct DB calls
- Use `config.js` for all external dependencies (DB URLs, keys, etc.)

---

## Design Patterns Used

### Repository Pattern (via Services)
Services encapsulate all database operations:
```javascript
// services/merchant.service.js
class MerchantService {
  async findById(id) {
    return Merchant.findById(id).lean();
  }

  async findWithPagination(filters, page, limit) {
    const skip = (page - 1) * limit;
    const [items, total] = await Promise.all([
      Merchant.find(filters).skip(skip).limit(limit).lean(),
      Merchant.countDocuments(filters)
    ]);
    return { items, total, totalPages: Math.ceil(total / limit), currentPage: page };
  }

  async create(data) {
    return new Merchant(data).save();
  }

  async update(id, data) {
    return Merchant.findByIdAndUpdate(id, data, { new: true });
  }
}
module.exports = new MerchantService();
```

### Middleware Chain Pattern
Every route follows: `auth → resEncrypt → reqDecrypt → controller`
```javascript
router.post("/feature/action", verifyToken, resEncrypt, reqDecrypt, controller.action);
```

### Factory Pattern (ApiError)
```javascript
const ApiError = require('../core/ApiError');

// Use static factory methods
throw ApiError.badRequest('Invalid merchant ID');
throw ApiError.notFound('Order not found');
throw ApiError.unauthorized('Token expired');
throw ApiError.forbidden('Insufficient permissions');
throw ApiError.internal('Database connection failed');
```

### Singleton Pattern (Services)
Export service instances (not classes) to ensure single instance:
```javascript
module.exports = new FeatureService();
```

---

## Route Definition Pattern

```javascript
// routes/feature.js
const express = require('express');
const router = express.Router();
const verifyToken = require('../middleware/auth');
const { resEncrypt, reqDecrypt } = require('../middleware/crypt');
const controller = require('../controllers/feature.controller');

// Standard middleware chain: auth → encrypt response → decrypt request → handler
router.get('/list', verifyToken, resEncrypt, reqDecrypt, controller.list);
router.get('/byid/:id', verifyToken, resEncrypt, reqDecrypt, controller.getById);
router.post('/create', verifyToken, resEncrypt, reqDecrypt, controller.create);
router.put('/update/:id', verifyToken, resEncrypt, reqDecrypt, controller.update);
router.delete('/delete/:id', verifyToken, resEncrypt, reqDecrypt, controller.delete);

module.exports = router;
```

### Register in `server/app.js`:
```javascript
const featureRouter = require('./routes/feature');
app.use('/api/feature', featureRouter);
```

---

## Controller Pattern

```javascript
// controllers/feature.controller.js
const featureService = require('../services/feature.service');

/**
 * Get paginated list of features
 * @route POST /api/feature/list
 */
module.exports.list = async (req, res) => {
  try {
    const page = Number(req.body?.page) || 1;
    const limit = Number(req.body?.pagesize) || 10;
    const sortby = req.body?.sortby || 'createdAt';
    const sortdirection = Number(req.body?.sortdirection) === 1 ? 1 : -1;
    const filters = req.body?.filters || {};

    const result = await featureService.findWithPagination(filters, page, limit, sortby, sortdirection);

    return res.success(
      result.items,
      'Features fetched successfully',
      res.createPagination(page, limit, result.total)
    );
  } catch (error) {
    console.error('Error fetching features:', error);
    return res.internalError('Failed to fetch features', {
      code: 500,
      type: 'DATABASE_ERROR',
      details: error.message
    });
  }
};

/**
 * Get single feature by ID
 * @route GET /api/feature/byid/:id
 */
module.exports.getById = async (req, res) => {
  try {
    const { id } = req.params;
    if (!id) return res.badRequest('Feature ID is required');

    const feature = await featureService.findById(id);
    if (!feature) return res.notFound('Feature not found');

    return res.success(feature, 'Feature fetched successfully');
  } catch (error) {
    console.error('Error fetching feature:', error);
    return res.internalError('Failed to fetch feature', { details: error.message });
  }
};

/**
 * Create new feature
 * @route POST /api/feature/create
 */
module.exports.create = async (req, res) => {
  try {
    const { name, description, status } = req.body;

    // Validation
    if (!name || !name.trim()) {
      return res.badRequest('Name is required');
    }

    const created = await featureService.create({
      name: name.trim(),
      description: description?.trim() || '',
      status: status || 'active',
      created_by: req.user?.id,
      created_by_name: req.user?.first_name
    });

    return res.created(created, 'Feature created successfully');
  } catch (error) {
    console.error('Error creating feature:', error);
    return res.internalError('Failed to create feature', { details: error.message });
  }
};

/**
 * Update feature
 * @route PUT /api/feature/update/:id
 */
module.exports.update = async (req, res) => {
  try {
    const { id } = req.params;
    const updateData = req.body;

    if (!id) return res.badRequest('Feature ID is required');

    const updated = await featureService.update(id, {
      ...updateData,
      updated_by: req.user?.id,
      updated_by_name: req.user?.first_name
    });

    if (!updated) return res.notFound('Feature not found');

    return res.success(updated, 'Feature updated successfully');
  } catch (error) {
    console.error('Error updating feature:', error);
    return res.internalError('Failed to update feature', { details: error.message });
  }
};
```

---

## Response Handler — MANDATORY

The `responseMiddleware` attaches helper methods to `res`. Use them ALWAYS:

```javascript
// ✅ Success responses
res.success(data, 'Message');                           // 200
res.success(data, 'Message', pagination);              // 200 with pagination
res.created(data, 'Created successfully');             // 201

// ✅ Error responses
res.badRequest('Validation failed');                   // 400
res.unauthorized('Token expired');                     // 401
res.forbidden('Access denied');                        // 403
res.notFound('Resource not found');                    // 404
res.internalError('Something went wrong', details);   // 500
res.validationError([{ field: 'email', msg: '...' }]); // 422

// ❌ NEVER use raw res.json() or res.send() for API responses
res.json({ status: true, data: result }); // WRONG
res.send({ error: 'failed' });            // WRONG
```

### Standard API Response Shape
```json
// Success
{
  "status": true,
  "message": "Success message",
  "data": { ... },
  "error": null,
  "pagination": {
    "currentPage": 1,
    "limit": 10,
    "totalPages": 5,
    "totalItems": 50
  }
}

// Error
{
  "status": false,
  "message": "Error message",
  "data": null,
  "error": {
    "code": 400,
    "type": "BAD_REQUEST",
    "details": "Detailed error explanation"
  }
}
```

---

## Mongoose Model Pattern

```javascript
// models/feature.js
const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const featureSchema = new Schema({
  name: { type: String, required: true, trim: true },
  description: { type: String, default: '' },
  status: { type: String, enum: ['active', 'inactive', 'archived'], default: 'active' },
  merchant_id: { type: Schema.Types.ObjectId, ref: 'merchant' },
  created_by: { type: String },
  created_by_name: { type: String },
  updated_by: { type: String },
  updated_by_name: { type: String }
}, {
  timestamps: true,  // Adds createdAt and updatedAt
  collection: 'features'
});

// Indexes for query performance
featureSchema.index({ merchant_id: 1, status: 1 });
featureSchema.index({ createdAt: -1 });

module.exports = mongoose.model('feature', featureSchema);
```

---

## Encryption/Decryption Flow

### How it works in this project:
1. **Client encrypts request** using AES-256-GCM, IV encrypted with RSA public key
2. **Server middleware `reqDecrypt`** decrypts the request body
3. **Controller processes** the plain request
4. **Server middleware `resEncrypt`** encrypts the response
5. **Client decrypts response** using stored IV

### Using crypto service:
```javascript
const { encrypt, decrypt, dataEncrypt, dataDecrypt } = require('../services/crypto');

// For JWT token encryption (stored in cookies)
const encryptedToken = encrypt(jwtToken);
const decryptedToken = decrypt(encryptedToken);

// For data encryption (legacy)
const encrypted = dataEncrypt(data, secretKey);
const decrypted = dataDecrypt(encrypted, secretKey);
```

### IMPORTANT: Never handle encryption manually in controllers — the middleware chain handles it.

---

## Authentication Flow

### JWT + Cookie-based auth:
1. Login → Generate JWT → Encrypt JWT → Store in HTTP-only cookie
2. Request → `verifyToken` middleware extracts from cookie/header → Decrypts → Verifies
3. `req.user` available in controllers after auth middleware

```javascript
// Accessing authenticated user in controllers
const userId = req.user.id;
const userEmail = req.user.email;
const userName = req.user.first_name;
```

---

## Database Query Best Practices

```javascript
// ✅ Use .lean() for read-only queries (5x faster)
const items = await Model.find(filters).lean();

// ✅ Use projection to select only needed fields
const merchant = await Merchant.findById(id, { name: 1, email: 1, status: 1 }).lean();

// ✅ Use Promise.all for parallel queries
const [items, total] = await Promise.all([
  Model.find(filters).skip(skip).limit(limit).sort(sort).lean(),
  Model.countDocuments(filters)
]);

// ✅ Use indexes for frequently queried fields
schema.index({ merchant_id: 1, createdAt: -1 });

// ✅ Use aggregation pipeline for complex queries
const result = await Model.aggregate([
  { $match: filters },
  { $group: { _id: '$status', count: { $sum: 1 } } },
  { $sort: { count: -1 } }
]);

// ❌ DON'T fetch all documents without pagination
const allItems = await Model.find({}); // NEVER DO THIS

// ❌ DON'T use string-based sort without validation
const sort = req.body.sort; // Could be injection vector
```

---

## Error Handling Standards

```javascript
// ✅ Always wrap async operations in try/catch
module.exports.action = async (req, res) => {
  try {
    // ... business logic
  } catch (error) {
    console.error('Descriptive context:', error);
    return res.internalError('User-friendly message', {
      code: 500,
      type: 'DESCRIPTIVE_ERROR_TYPE',
      details: error.message
    });
  }
};

// ✅ Validate early, fail fast
if (!req.body.name) return res.badRequest('Name is required');
if (!mongoose.Types.ObjectId.isValid(id)) return res.badRequest('Invalid ID format');

// ✅ Use ApiError for service-level errors
const ApiError = require('../core/ApiError');
if (!merchant) throw ApiError.notFound('Merchant not found');
```

---

## Service Layer Pattern

```javascript
// services/feature.service.js
const FeatureModel = require('../models/feature');
const mongoose = require('mongoose');

class FeatureService {
  /**
   * Find features with pagination and filters
   */
  async findWithPagination(filters = {}, page = 1, limit = 10, sortby = 'createdAt', sortdirection = -1) {
    const query = this._buildFilters(filters);
    const skip = (page - 1) * limit;

    const [items, total] = await Promise.all([
      FeatureModel.find(query)
        .sort({ [sortby]: sortdirection, _id: sortdirection })
        .skip(skip)
        .limit(limit)
        .lean(),
      FeatureModel.countDocuments(query)
    ]);

    return { items, total, totalPages: Math.ceil(total / limit), currentPage: page };
  }

  /**
   * Find single feature by ID
   */
  async findById(id) {
    if (!mongoose.Types.ObjectId.isValid(id)) return null;
    return FeatureModel.findById(id).lean();
  }

  /**
   * Create new feature
   */
  async create(data) {
    const feature = new FeatureModel(data);
    return feature.save();
  }

  /**
   * Update feature by ID
   */
  async update(id, data) {
    if (!mongoose.Types.ObjectId.isValid(id)) return null;
    return FeatureModel.findByIdAndUpdate(id, data, { new: true }).lean();
  }

  /**
   * Delete feature by ID (soft delete preferred)
   */
  async delete(id) {
    return FeatureModel.findByIdAndUpdate(id, { status: 'archived' }, { new: true });
  }

  /**
   * Build MongoDB query filters from request body
   * @private
   */
  _buildFilters(rawFilters = {}) {
    const filters = {};

    if (rawFilters.name?.trim()) {
      filters.name = new RegExp(rawFilters.name.trim(), 'i');
    }
    if (rawFilters.status) {
      filters.status = rawFilters.status;
    }
    if (rawFilters.merchant_id) {
      filters.merchant_id = rawFilters.merchant_id;
    }
    if (rawFilters.from_date || rawFilters.to_date) {
      filters.createdAt = {};
      if (rawFilters.from_date) filters.createdAt.$gte = new Date(rawFilters.from_date);
      if (rawFilters.to_date) filters.createdAt.$lte = new Date(rawFilters.to_date);
    }

    return filters;
  }
}

module.exports = new FeatureService();
```

---

## Security Standards

1. **Input Validation**: Always validate and sanitize inputs in controllers
2. **Parameterized Queries**: Mongoose handles this — never use string concatenation for queries
3. **Rate Limiting**: Applied globally via `apiRateLimiter`, sensitive ops get `sensitiveOperationsRateLimiter`
4. **Auth on every route**: All API routes use `verifyToken` except public endpoints
5. **Encryption**: All request/response encrypted via middleware (when enabled in config)
6. **CORS**: Whitelist-based origin validation
7. **Headers**: Helmet + custom security headers (X-Frame-Options, X-Content-Type-Options, HSTS)
8. **Session Validation**: `validateSession` middleware validates session state
9. **Soft Deletes**: Prefer `status: 'archived'` over actual deletion
10. **No secrets in code**: All secrets via `.env` → `config.js`

---

## Code Quality Standards

### Naming Conventions
- Files: `snake_case` for routes/controllers/models, `camelCase` for services
- Variables: `camelCase`
- Constants: `UPPER_SNAKE_CASE`
- Models: `PascalCase` (collection names: `snake_case`)

### Async/Await
- ALWAYS use async/await (no callbacks, no raw .then chains in controllers)
- Use `Promise.all()` for parallel operations

### Comments
```javascript
/**
 * Brief description of what this function does
 * @param {Object} req - Express request
 * @param {Object} res - Express response
 * @route POST /api/feature/action
 */
```

### Logging
- `console.error()` for errors (with context)
- `console.log()` for debug info (remove before committing)
- Never log sensitive data (passwords, tokens, card numbers)

---

## Testing (Vitest)

```javascript
// tests/feature.test.js
import { describe, it, expect, beforeEach } from 'vitest';

describe('FeatureService', () => {
  it('should create a feature', async () => {
    const result = await featureService.create({ name: 'Test' });
    expect(result).toBeDefined();
    expect(result.name).toBe('Test');
  });
});
```

---

## DO NOT

- ❌ Put DB queries directly in controllers — use services
- ❌ Use `res.json()` or `res.send()` directly — use `res.success()` / `res.error()`
- ❌ Skip error handling — every async operation needs try/catch
- ❌ Use callbacks — async/await only
- ❌ Hardcode secrets — use config.js / .env
- ❌ Fetch all documents without pagination — always paginate
- ❌ Skip authentication — every route needs `verifyToken`
- ❌ Skip encryption middleware — standard chain is `verifyToken, resEncrypt, reqDecrypt`
- ❌ Modify frontend files — scope is `server/` only
- ❌ Use `var` — use `const` and `let`
- ❌ Delete data permanently — use soft deletes (status: 'archived')
- ❌ Log sensitive data — mask card numbers, hide tokens
