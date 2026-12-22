# office-lights

per-desk status lights. esp32-s3 (arduino core 3.x) polls a next.js 16 app, gets RRGGBB back

## layout
- firmware/status_light/ - arduino sketch, secrets.h is gitignored
- web/ - next.js app router, upstash redis (in-memory fallback in dev), server actions for writes
- web/proxy.ts - ip allowlists (next 16 renamed middleware to proxy)

## device contract (don't break it)
GET /api/status, Authorization: Bearer <token>, 200 body is exactly RRGGBB, anything else = failure
optional x-poll response header = seconds until the next check, firmware clamps it and falls back to 60s

## decisions already made
- sick and pto are one status ("out") on purpose
- status resolution lives server-side, firmware stays dumb
- newest covering override wins over weekly schedule

## working style
- run proposed changes by me before applying, don't expand scope
- code comments: terse, lowercase start, no trailing periods
- `cd web && npm test` for logic tests, `npx next build` before calling it done