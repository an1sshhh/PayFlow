#!/bin/bash

# Performance Testing Script for Angular Application
echo "🚀 Starting Performance Testing..."

# Build the application
echo "📦 Building production version..."
npm run build:prod

if [ $? -ne 0 ]; then
    echo "❌ Build failed!"
    exit 1
fi

# Start development server in background
echo "🌐 Starting development server..."
npm run start &
SERVER_PID=$!

# Wait for server to start
echo "⏳ Waiting for server to start..."
sleep 15

# Check if server is running
if ! curl -s http://localhost:4200 > /dev/null; then
    echo "❌ Server failed to start!"
    kill $SERVER_PID 2>/dev/null
    exit 1
fi

echo "✅ Server is running!"

# Run Lighthouse audit
echo "🔍 Running Lighthouse performance audit..."
npx lighthouse http://localhost:4200 \
  --only-categories=performance,accessibility,best-practices,seo \
  --chrome-flags="--headless --no-sandbox" \
  --output=html \
  --output-path=./lighthouse-report.html \
  --preset=desktop

# Check if lighthouse command was successful
if [ $? -eq 0 ]; then
    echo "✅ Lighthouse audit completed successfully!"
    echo "📊 Report saved to lighthouse-report.html"
else
    echo "❌ Lighthouse audit failed!"
fi

# Run additional performance tests
echo "📈 Running additional performance tests..."

# Test bundle size
echo "📦 Analyzing bundle size..."
npm run analyze

# Stop the server
echo "🛑 Stopping development server..."
kill $SERVER_PID 2>/dev/null

echo "🎉 Performance testing completed!"
echo "📋 Results:"
echo "   - Lighthouse report: lighthouse-report.html"
echo "   - Bundle analysis: Check the webpack-bundle-analyzer output"
