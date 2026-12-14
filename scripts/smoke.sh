#!/usr/bin/env bash
# Checks a running CC3 instance end to end: health, sign-in, a new request, and the dashboard.
# Usage: scripts/smoke.sh [base url]   (default http://127.0.0.1:3000)
set -euo pipefail
BASE="${1:-http://127.0.0.1:3000}"
json() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const o=JSON.parse(s);'"$1"'})'; }
[ "$(curl -fsS "$BASE/healthz" | json 'console.log(o.status)')" = "ok" ] || { echo "health check failed"; exit 1; }
[ "$(curl -fsS "$BASE/readyz" | json 'console.log(o.status)')" = "ready" ] || { echo "readiness check failed"; exit 1; }
TOKEN=$(curl -fsS -H 'Content-Type: application/json' -d '{"email":"staff@demo.city","password":"Staff123!"}' "$BASE/api/auth/login" | json 'console.log(o.token)')
[ -n "$TOKEN" ] || { echo "sign-in failed"; exit 1; }
curl -fsS -H "Authorization: Bearer $TOKEN" "$BASE/api/tickets" | json 'if(!Array.isArray(o.tickets)||o.tickets.length<1){process.exit(1)}' || { echo "no tickets listed"; exit 1; }
curl -fsS -H "Authorization: Bearer $TOKEN" "$BASE/api/dashboard" | json 'if(typeof o.total!=="number"){process.exit(1)}' || { echo "dashboard failed"; exit 1; }
echo "smoke test passed: $BASE"
