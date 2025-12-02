#!/bin/bash

echo "🧪 Testing view_count increment"
echo "================================"

# Lấy 1 bài bất kỳ
echo "1. Fetching random article..."
ARTICLE=$(curl -s http://localhost:3000/api/articles?page=1&limit=1 | grep -o '"_id":"[^"]*"' | head -1 | cut -d'"' -f4)

if [ -z "$ARTICLE" ]; then
  echo "❌ No articles found in database"
  exit 1
fi

echo "   Article ID: $ARTICLE"
echo ""

# Test view 3 lần
for i in {1..3}; do
  echo "$i. Viewing article (request #$i)..."

  RESPONSE=$(curl -s "http://localhost:3000/api/articles/$ARTICLE")
  VIEW_COUNT=$(echo $RESPONSE | grep -o '"view_count":[0-9]*' | cut -d':' -f2)

  if [ -z "$VIEW_COUNT" ]; then
    echo "   ❌ view_count not found in response"
    echo "   Response: $RESPONSE" | head -c 200
  else
    echo "   ✅ view_count = $VIEW_COUNT"
  fi

  echo ""
  sleep 1
done

echo "================================"
echo "Expected: view_count should increase from N to N+3"
echo "If not increasing, check server logs for errors"
