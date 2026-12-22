# office-lights

> **todo, high priority, before adding a remote or pushing anywhere:** `firmware/status_light/secrets.example.h`
> holds the real wifi ssid/password, committed in `cd27e79` and kept on purpose for testing. swapping the values
> isn't enough, every commit since still carries them. when testing is done:
> 1. replace them with placeholders in `secrets.example.h`
> 2. rewrite history so no commit contains them, e.g. `git filter-repo --replace-text <file listing the two values>`
>    (`brew install git-filter-repo`), then check with `git log -p --all -S '<password>'` that nothing comes back
> 3. rotate the wifi password anyway if the repo was ever copied or shared before the rewrite

per-desk status lights. esp32-s3 polls a tiny next.js app on vercel, gets back a hex color, shows it

```
firmware/status_light/   arduino sketch (esp32-s3 devkitc-1 / n16r8, onboard ws2812)
web/                     next.js 16 app: board, people/devices, device endpoint
```

## how it fits together

- **one app, three surfaces**: board at `/` (week grid + today summary + date ranges), `/people` (weekly schedules, device tokens, last-seen), `/api/status` (device endpoint)
- **storage**: upstash redis, three hashes. `ol:people` (id -> person json incl. overrides), `ol:devices` (token -> person id), `ol:seen` (token -> last poll). no db, no orm, no migrations
- **writes are server actions**, so there's no rest api to secure besides the device endpoint
- **status resolution is server-side**: newest covering override wins, else weekly schedule. device never knows what a calendar is
- **sick and pto are one status ("out")** on purpose

device contract:

```
GET /api/status
Authorization: Bearer <token>
User-Agent: office-light/2
-> 200 "0000FF"   (body is exactly RRGGBB, x-status header has the name,
                   x-poll = seconds until the next check)
-> 401            token rejected, light shows purple/red right away
-> 404/403/5xx    light counts it as a miss, goes stale purple after 3
```

**pacing is server-side** (`web/lib/poll.ts`): every minute 6am-7pm office time, every 30 min overnight,
never sleeping past 6am. change it there, no reflash. firmware clamps x-poll to 15s-60min and falls back
to 1 min if it's missing. `office-light/1` firmware ignores x-poll and checks every 10 min; the server reads
the user agent so those lights aren't flagged stale

## run locally

```
cd web
npm install
npm run dev        # no redis env = in-memory store, resets on restart
npm test           # resolve/date/allowlist logic
```

## deploy

1. push `web/` to a repo, import in vercel (root dir `web`)
2. storage -> marketplace -> upstash redis, connect to the project. it sets `KV_REST_API_URL` / `KV_REST_API_TOKEN`, which the app reads
3. env vars:

| var | what |
|---|---|
| `ADMIN_ALLOW` | comma list of ips/cidrs allowed to see the board. vpn egress |
| `DEVICE_ALLOW` | comma list allowed to hit `/api/status`. guest network egress |
| `OFFICE_TZ` | defaults to `America/New_York` |
| `KV_PREFIX` | defaults to `ol:`, change if sharing the redis db |

unset allowlist = open. production with no redis env throws instead of silently using memory

4. add people on `/people`, mint a token per light, paste into `secrets.h`

## flash

1. arduino ide, esp32 core 3.x, board "ESP32S3 Dev Module"
2. `cp secrets.example.h secrets.h`, fill in
3. flash, watch serial at 115200. it prints its mac, give that to it if the guest net needs whitelisting

led states (the led runs on its own task, so network work never freezes it):
- white breathe: joining wifi, then until the first answer comes in
- status color, gentle breathe: all good. blue office, green remote, red out, amber conference, dark = off
- quick fades to white and back over whatever it's showing: a check is in flight (at least two 0.6s pulses)
- slow purple breathe: 3 misses in a row, or no wifi. means "don't trust me"
- purple swelling to red: token rejected (401), make a new one on /people
- no wifi for 15 min: reboots

buttons: **boot** = check now, no reboot. **reset** = full reboot, which checks as soon as wifi is back

## gotchas

- **tls**: `roots.h` has isrg x1 + x2. confirm your host actually chains to one of them (`openssl s_client -showcerts`), especially on a custom domain
- **ntp**: cert validation wants a real clock. if the guest net blocks udp 123 the serial log will say so
- **led pin**: 48 on most s3 devkitc-1 clones, 38 on rev 1.1. set `LED_PIN` in secrets.h if it's dark
- **vercel hobby is personal/non-commercial only**. an internal glock tool is commercial, so this belongs on a pro/team account
- **redis budget**: ~3 commands per poll. 12 lights at 1/min by day and 1/30min overnight is ~290k polls and ~870k commands/month before ui traffic, check your upstash plan
- anyone on the vpn can edit anyone. fine for a team, swap in entra sso if that stops being fine
