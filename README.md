# office-lights

Desk status lights. An ESP32-S3 polls a Next.js app for a color and shows it on its onboard RGB LED.

```
firmware/status_light/   main sketch
firmware/led_test/       LED test sketch, no wifi or secrets needed
web/                     Next.js app: board, people/devices admin, device endpoint
STLs/                    case and diffuser models
```

## Web

Requires Node 22.6+.

```
cd web
npm install
npm run dev
npm test
npm run typecheck
```

Without Redis credentials, `npm run dev` uses an in-memory store that is lost on restart.

### Configuration

| Variable | Description |
|---|---|
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | Upstash Redis credentials. `UPSTASH_REDIS_REST_URL` / `_TOKEN` also work. Required in production |
| `ADMIN_ALLOW` | Comma-separated IPs/IPv4 CIDRs allowed to reach the UI |
| `DEVICE_ALLOW` | Same, for `/api/status` |
| `OFFICE_TZ` | Default `America/New_York` |
| `KV_PREFIX` | Redis key prefix, default `ol:` |

The UI has no login. `ADMIN_ALLOW` is the only access control, anyone who passes it can edit anyone, and an unset list allows everyone.

### Deployment

Runs on Vercel with the root directory set to `web`. Connect an Upstash Redis database, which sets the `KV_*` variables, then set both allowlists.

Each poll costs about 3 Redis commands. 12 lights comes to roughly 870k commands a month.

## Firmware

Requires an ESP32-S3-DevKitC-1 or clone and arduino-esp32 core 3.x.

1. Add a person at `/people` and create a device token.
2. `cp secrets.example.h secrets.h` in `firmware/status_light` and fill it in.
3. Flash with board "ESP32S3 Dev Module". Serial is 115200 baud.

The LED is on GPIO 48 on most boards and 38 on rev 1.1. Override with `LED_PIN` in `secrets.h`.

To run against a local dev server, set `API_HOST` to your machine's LAN IP, `API_PORT` to 3000 and `API_HTTPS` to 0.

### LED states

| LED | Meaning |
|---|---|
| Blue / green / red / amber | Office / remote / out / conference |
| Dark | Off |
| White, breathing | Connecting |
| White pulses | Poll in progress |
| Purple, breathing | No wifi, or 3 failed polls in a row |
| Purple to red | Token rejected or malformed response, serial log says which |

The BOOT button polls immediately. The device reboots after 15 minutes without wifi, or if the watchdog trips.

## Device protocol

```
GET /api/status
Authorization: Bearer <token>
User-Agent: office-light/2

200 OK
x-status: office
x-poll: 60

0000FF
```

The body is exactly `RRGGBB`. A 401 means the token is invalid. A 401 or a 200 with a malformed body shows on the LED immediately, anything else only after 3 failed polls in a row. All failures are retried after 60 seconds.

`x-poll` is the number of seconds until the next poll, clamped by the firmware to 15s-60min. The server sends 60 from 6am to 7pm office time and up to 1800 overnight (`web/lib/poll.ts`). Firmware that identifies as `office-light/1` ignores it and polls every 10 minutes.

Status is resolved on the server: the newest override covering today wins, otherwise the weekly schedule applies.

## Troubleshooting

- **TLS errors:** `roots.h` trusts ISRG Root X1/X2 and GTS Root R1/R4. Check your host's chain with `openssl s_client -connect <host>:443 -showcerts`.
- **NTP sync fails:** certificate validation needs a valid clock, so the network has to allow outbound UDP 123.
- **SSID not visible:** the ESP32-S3 only supports 2.4 GHz.
- **Network requires MAC registration:** the MAC is printed to serial at boot.
