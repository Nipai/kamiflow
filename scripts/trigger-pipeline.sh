#!/usr/bin/env bash
# KamiFlow Master Sync Pipeline Trigger Script
# Voert alle drie de verwerkingsstappen achter elkaar uit via de beveiligde Next.js cron route:
# 1. Sync actieve mailboxen
# 2. Classificeer openstaande berichten
# 3. Stuur facturen door naar het boekhoudadres

set -euo pipefail

BASE_URL="${KAMIFLOW_URL:-http://127.0.0.1:3002}"
SECRET="${CRON_SECRET:-}"

if [ -z "$SECRET" ] && [ -f "/root/projects/kamiflow/.env.local" ]; then
  SECRET=$(grep -E '^CRON_SECRET=' /root/projects/kamiflow/.env.local | cut -d '=' -f2- | tr -d '"'\'' ' || true)
fi

if [ -z "$SECRET" ] && [ -f "/root/projects/kamiflow/.env" ]; then
  SECRET=$(grep -E '^CRON_SECRET=' /root/projects/kamiflow/.env | cut -d '=' -f2- | tr -d '"'\'' ' || true)
fi

if [ -z "$SECRET" ]; then
  echo "Fout: CRON_SECRET is niet gevonden in omgevingsvariabelen, .env.local of .env" >&2
  exit 1
fi

echo "Kamiflow Master Pipeline aanroepen op ${BASE_URL}/api/cron/run-all..."

RESPONSE=$(curl -s -w "\n%{http_code}" -X POST "${BASE_URL}/api/cron/run-all" \
  -H "Authorization: Bearer ${SECRET}" \
  -H "Content-Type: application/json" \
  -d '{"stopOnError": false}')

HTTP_STATUS=$(echo "$RESPONSE" | tail -n1)
BODY=$(echo "$RESPONSE" | sed '$d')

if [ "$HTTP_STATUS" -eq 200 ]; then
  echo "✅ Master Pipeline succesvol uitgevoerd (HTTP 200):"
  echo "$BODY" | jq . 2>/dev/null || echo "$BODY"
  exit 0
else
  echo "❌ Master Pipeline fout (HTTP $HTTP_STATUS):" >&2
  echo "$BODY" | jq . 2>/dev/null || echo "$BODY" >&2
  exit 1
fi
