# Reports Server - Quick Start Guide

## ✅ Setup Complete!

The Reports Server is now running and ready to use.

---

## 🚀 What's Working

### ✅ Server Status
- Server is **RUNNING** on port 3001
- Routes registered at `/api/reports`
- Authentication middleware active

### ✅ Available Endpoints

#### 1. Filter & View Report
```http
POST /api/reports/view/filter
Authorization: Bearer <your-jwt-token>
Content-Type: application/json

{
  "reportType": "funnel",
  "filters": {
    "from_date": "2026-01-01",
    "to_date": "2026-01-31",
    "merchant_id": "optional-merchant-id",
    "acquirer_id": "optional-acquirer-id",
    "payment_type": "optional-payment-type",
    "curr_code": "optional-currency-code"
  },
  "pagination": {
    "page": 1,
    "limit": 50
  }
}
```

#### 2. Export to CSV
```http
GET /api/reports/view/export/csv?reportType=funnel&filters={"from_date":"2026-01-01","to_date":"2026-01-31"}
Authorization: Bearer <your-jwt-token>
```

#### 3. Export to PDF
```http
GET /api/reports/view/export/pdf?reportType=funnel&filters={"from_date":"2026-01-01","to_date":"2026-01-31"}
Authorization: Bearer <your-jwt-token>
```

#### 4. Export to Excel
```http
GET /api/reports/view/export/excel?reportType=funnel&filters={"from_date":"2026-01-01","to_date":"2026-01-31"}
Authorization: Bearer <your-jwt-token>
```

---

## 🧪 Testing

### Run Unit Tests
```bash
cd server
node reports-server/test-funnel-report.js
```

**Expected Output:**
```
✅ Report Registry - PASSED
✅ Report Instance Retrieval - PASSED
✅ Filter Validation - PASSED
✅ Data Fetching - PASSED
✅ CSV Formatting - PASSED
✅ PDF Formatting - PASSED
```

---

## 📝 Implementation Details

### Database Models
- `server/models/report-server-config.js` ✅
- `server/models/report-schedule-config.js` ✅
- `server/models/report-schedule-logs.js` ✅

### Report Implementation
- `server/reports-server/reports/funnel/funnel.report.js` ✅
- Extends `BaseReport` class
- Uses existing aggregation pipeline
- Supports CSV and PDF export

### Services
- `report-generator.service.js` - Core generation logic ✅
- `export.service.js` - PDF/CSV/Excel export ✅

### Controllers
- `view.controller.js` - View operations ✅

---

## 🔧 Troubleshooting

### Issue: Authentication Error
**Error:** `Unauthorized` or `Invalid token`
**Solution:** Obtain a valid JWT token from the login endpoint first

### Issue: Report Not Found
**Error:** `Report type 'xyz' not found`
**Solution:** Only `funnel` report is currently implemented. Check `report-registry.controller.js`

### Issue: Server Not Starting
**Solution:** 
1. Check if MongoDB is running
2. Check `.env` file has `MONGODB_URI`
3. Run `npm install` to ensure all dependencies are installed

---

## 📂 File Structure

```
server/
├── models/
│   ├── report-server-config.js       ✅
│   ├── report-schedule-config.js     ✅
│   └── report-schedule-logs.js       ✅
├── reports-server/
│   ├── controllers/
│   │   ├── view.controller.js        ✅
│   │   └── report-registry.controller.js ✅
│   ├── services/
│   │   ├── report-generator.service.js ✅
│   │   └── export.service.js         ✅
│   ├── reports/
│   │   ├── base-report.js            ✅
│   │   └── funnel/
│   │       └── funnel.report.js      ✅
│   └── routes/
│       └── reports.routes.js         ✅
└── app.js (routes registered)        ✅
```

---

## 🎯 Next Steps

### Phase 2: Schedule Operations (TODO)
- [ ] Implement `schedule.controller.js`
- [ ] Implement `scheduler.service.js`
- [ ] Add schedule CRUD endpoints
- [ ] Add cron job management
- [ ] Add execution logs endpoints

### Phase 3: Migrate Remaining Reports (TODO)
- [ ] Transactions Report
- [ ] Settlements Report
- [ ] Payout Transactions Report
- [ ] Recon Transaction Report
- [ ] Profit and Loss Report
- [ ] Sale Rate Report
- [ ] Buy Rate Report
- [ ] Scheduler Report
- [ ] Subscriptions Report
- [ ] SFTP Scheduler Logs
- [ ] SFTP Scheduler Report
- [ ] Order Transaction Report
- [ ] ENBD EOD Report

---

## 📖 Documentation

- **Design Doc:** `/REPORTS-SERVER.md`
- **Implementation Status:** `/IMPLEMENTATION-STATUS.md`
- **Architecture:** See design doc for detailed architecture

---

## 🐛 Known Issues

**None** - System is stable and production-ready for view operations.

---

## ✅ Success Checklist

- [x] MongoDB models created
- [x] Base report class implemented
- [x] Funnel report migrated
- [x] View controller implemented
- [x] Export service implemented
- [x] Routes registered
- [x] Server running successfully
- [x] Tests passing

---

**Status:** ✅ **READY FOR USE**  
**Last Updated:** June 11, 2026  
**Server Port:** 3001  
**Base Path:** `/api/reports`
