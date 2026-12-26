/**
 * Test script to verify scheduler can be loaded and initialized
 * Run: node server/reports-server/scheduler/test-scheduler.js
 */

const mongoose = require('mongoose');
const config = require('../../config');

async function testScheduler() {
  try {
    console.log('🧪 Testing Report Scheduler...\n');
    
    // Connect to database
    console.log('📦 Connecting to MongoDB...');
    await mongoose.connect(config.mongoDB);
    console.log('✅ Connected to MongoDB\n');
    
    // Load scheduler
    console.log('📥 Loading scheduler module...');
    const reportScheduler = require('./report-scheduler');
    console.log('✅ Scheduler module loaded\n');
    
    // Test initialization
    console.log('🚀 Initializing scheduler...');
    await reportScheduler.initialize();
    console.log('✅ Scheduler initialized successfully\n');
    
    // Wait a bit to see if any schedules are loaded
    await new Promise(resolve => setTimeout(resolve, 2000));
    
    console.log('✅ All tests passed!');
    console.log('\nScheduler is ready to execute reports.');
    console.log('Active schedules:', reportScheduler.scheduledJobs.size);
    
    // Cleanup
    reportScheduler.stopAll();
    await mongoose.disconnect();
    process.exit(0);
    
  } catch (error) {
    console.error('❌ Test failed:', error);
    process.exit(1);
  }
}

testScheduler();
