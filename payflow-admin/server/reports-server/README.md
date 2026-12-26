# Reports Server

Generic reporting system for all reports in the PayFlow Admin Panel.

## 🚀 Quick Start

### 1. Initialize Report Configurations
```bash
cd server
node reports-server/seed-reports-config.js
```

### 2. Test the API

#### View Funnel Report
```bash
curl -X POST http://localhost:3001/api/reports/view/filter \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "reportType": "funnel",
    "filters": {
      "from_date": "2026-01-01",
      "to_date": "2026-01-31"
    },
    "pagination": {
      "page": 1,
      "limit": 50
    }
  }'
```

#### Export Funnel Report to CSV
```bash
curl -X GET "http://localhost:3001/api/reports/view/export/csv?reportType=funnel&filters={\"from_date\":\"2026-01-01\",\"to_date\":\"2026-01-31\"}" \
  -H "Authorization: Bearer YOUR_TOKEN" \
  --output funnel-report.csv
```

## 📁 Structure

```
reports-server/
├── controllers/
│   ├── view.controller.js
│   ├── schedule.controller.js (TODO)
│   └── report-registry.controller.js
├── services/
│   ├── report-generator.service.js
│   ├── export.service.js
│   └── scheduler.service.js (TODO)
├── reports/
│   ├── base-report.js
│   └── funnel/
│       └── funnel.report.js
├── routes/
│   └── reports.routes.js
└── seed-reports-config.js
```

## 📊 Implemented Reports

- ✅ **Funnel Report** - Transaction funnel analysis

## 🔜 TODO

- [ ] Implement Schedule operations
- [ ] Migrate remaining 12 reports
- [ ] Add scheduler service with cron jobs
- [ ] Implement report-schedule-logs functionality
- [ ] Add frontend integration

## 🎯 Adding a New Report

1. Create report class in `reports/[report-name]/[report-name].report.js`
2. Extend `BaseReport` class
3. Implement required methods: `fetchData()`, `formatForExport()`
4. Register in `controllers/report-registry.controller.js`
5. Add configuration in `seed-reports-config.js`
6. Run seed script

## 📝 Models

- `server/models/report-server-config.js` - Report configurations
- `server/models/report-schedule-config.js` - Schedule configurations (TODO)
- `server/models/report-schedule-logs.js` - Execution logs (TODO)
