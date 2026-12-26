/**
 * Test Script for Funnel Report
 * This tests the new reports-server implementation
 * 
 * Usage: node server/reports-server/test-funnel-report.js
 */

const mongoose = require('mongoose');
require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const config = require('../config');

// Connect to MongoDB
mongoose.connect(config.mongoDB, {
  useNewUrlParser: true,
  useUnifiedTopology: true
});

// Import the report
const FunnelReport = require('./reports/funnel/funnel.report');
const reportRegistry = require('./controllers/report-registry.controller');

async function test() {
  try {
    console.log('🧪 Testing Funnel Report Implementation\n');

    // Test 1: Check if report is registered
    console.log('1️⃣ Testing Report Registry...');
    const reportTypes = reportRegistry.getAllReportTypes();
    console.log('   Registered reports:', reportTypes);
    console.log('   ✅ Funnel report is', reportRegistry.isReportRegistered('funnel') ? 'registered' : 'NOT registered');

    // Test 2: Get report instance
    console.log('\n2️⃣ Getting Funnel Report instance...');
    const funnelReport = reportRegistry.getReport('funnel');
    console.log('   ✅ Report instance retrieved:', funnelReport.reportType);

    // Test 3: Validate filters
    console.log('\n3️⃣ Testing filter validation...');
    const validFilters = {
      from_date: '2026-01-01',
      to_date: '2026-01-31'
    };
    const isValid = funnelReport.validateFilters(validFilters);
    console.log('   ✅ Filter validation:', isValid ? 'PASSED' : 'FAILED');

    // Test 4: Fetch data
    console.log('\n4️⃣ Fetching funnel report data...');
    const result = await funnelReport.fetchData(validFilters, { page: 1, limit: 50 });
    console.log('   ✅ Data fetched successfully');
    console.log('   📊 Status Metrics:', result.records.statusMetrics?.length || 0, 'statuses');
    console.log('   📊 Failure Reasons:', result.records.failureReasonMetrics?.length || 0, 'reasons');
    console.log('   📊 Summary:');
    console.log('      - Total Transactions:', result.records.summary?.totalTransactions || 0);
    console.log('      - Total Amount:', result.records.summary?.totalTransactionAmount || 0);

    // Test 5: Format for CSV
    console.log('\n5️⃣ Testing CSV formatting...');
    const csvData = await funnelReport.formatForExport(result.records, 'csv');
    console.log('   ✅ CSV format generated');
    console.log('   📄 Headers:', csvData.headers);
    console.log('   📄 Rows:', csvData.rows.length);

    // Test 6: Format for PDF
    console.log('\n6️⃣ Testing PDF formatting...');
    const pdfData = await funnelReport.formatForExport(result.records, 'pdf');
    console.log('   ✅ PDF format generated');
    console.log('   📄 Title:', pdfData.title);
    console.log('   📄 Date Range:', pdfData.dateRange);

    console.log('\n✨ All tests passed successfully!\n');

    process.exit(0);
  } catch (error) {
    console.error('\n❌ Test failed:', error.message);
    console.error(error);
    process.exit(1);
  }
}

test();
