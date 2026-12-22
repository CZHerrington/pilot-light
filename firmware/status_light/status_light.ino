// office status light
// polls the backend for this desk's color and shows it on the onboard rgb led
// target: esp32-s3 devkitc-1 clone (n16r8), arduino-esp32 core 3.x

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <esp_system.h>
#include <esp_task_wdt.h>
#include <stdarg.h>
#include <time.h>
#include <atomic>

#include "secrets.h"  // copy secrets.example.h -> secrets.h
#include "roots.h"

// set API_HTTPS 0 + API_PORT 3000 in secrets.h to hit `next dev` on the lan over plain http
#ifndef API_HTTPS
  #define API_HTTPS 1
#endif
#ifndef API_PORT
  #define API_PORT 443
#endif

// onboard led is gpio48 on most s3 devkitc-1 boards, gpio38 on rev 1.1
// override LED_PIN in secrets.h if yours is different or you move to an external pixel
#ifndef LED_PIN
  #ifdef RGB_BUILTIN
    #define LED_PIN RGB_BUILTIN
  #else
    #define LED_PIN 48
  #endif
#endif

// core 2.x called it neopixelWrite
#if ESP_ARDUINO_VERSION_MAJOR < 3
  #define rgbLedWrite neopixelWrite
#endif

// ws2812 at full blast is a flashlight, keep it civil
#define BRIGHTNESS 255  // 0-255

// the server paces checks via an x-poll header: every minute by day, every 30 min overnight
// DEFAULT_POLL_MS is only for a server that doesn't send it, and whatever it says gets clamped
static const uint32_t DEFAULT_POLL_MS = 60UL * 1000UL;
static const uint32_t MIN_POLL_MS    = 15UL * 1000UL;
static const uint32_t MAX_POLL_MS    = 60UL * 60UL * 1000UL;
static const uint32_t RETRY_MS       = 60UL * 1000UL;         // retry sooner after a miss
static const uint8_t  FAILS_TO_STALE = 3;                     // ~3 min of misses before we admit it, ~4 if every handshake stalls
static const uint32_t WIFI_RETRY_MS  = 10UL * 1000UL;         // gap between reconnect attempts
static const uint32_t WIFI_REBOOT_MS = 15UL * 60UL * 1000UL;  // no wifi this long -> reboot
static const uint32_t DIAG_MS        = 60UL * 1000UL;         // status dump cadence while a monitor is attached
static const time_t   CLOCK_VALID    = 1700000000;            // anything before late 2023 means ntp hasn't synced

// while a check is in flight the led pulses from whatever it was showing to CHECK_COLOR and back
// white = network activity, same as joining wifi. override in secrets.h
#ifndef CHECK_COLOR
  #define CHECK_COLOR 0xFFFFFF
#endif
static const uint32_t CHECK_PULSE_MS = 600;  // one fade out to white and back
static const uint32_t CHECK_PULSES   = 2;    // a fast check still gets this many

// boot button on the devkit: press = check now, no reboot
// reset (en) is a hardware reset the sketch can't see, but it checks right after booting anyway
#ifndef CHECK_BUTTON_PIN
  #define CHECK_BUTTON_PIN 0
#endif

// posix tz for log timestamps only, tls uses utc either way. override in secrets.h if not eastern
#ifndef LOG_TZ
  #define LOG_TZ "EST5EDT,M3.2.0,M11.1.0"
#endif

static uint32_t currentColor = 0;  // last good color from the server, 0xRRGGBB
static uint8_t  failCount    = 0;
static uint32_t lastPoll     = 0;
static uint32_t nextPollIn   = 0;   // poll immediately on boot
static uint32_t wifiLostAt   = 0;
static bool     haveColor    = false;
static bool     clockTried   = false;
static bool     badAnswer    = false;  // last http answer was a 401 or a 200 that isn't RRGGBB
static uint32_t pollMs       = DEFAULT_POLL_MS;  // interval the server last asked for
static volatile bool checkRequested = false;    // set by the boot button isr
static TaskHandle_t  ledTaskHandle  = nullptr;

// up here, not in the led section: the arduino preprocessor puts its generated prototypes
// above the first function, so types they mention have to be declared before that
enum LedMode : uint8_t { LED_BLANK, LED_JOINING, LED_STALE, LED_UNAUTHORIZED, LED_STATUS };

// diagnostics, kept with no monitor attached so plugging in later still shows what went wrong
static char     lastErr[160] = "none";
static uint32_t lastErrAt    = 0;
static uint32_t lastOkAt     = 0;
static uint32_t pollsOk      = 0;
static uint32_t pollsFailed  = 0;
static uint32_t lastDiag     = 0;
static bool     serialWas    = false;

// breadcrumb: what the loop was doing last. lives in rtc ram, not flash, so it survives a watchdog
// reset but not a power cycle. one fixed slot, overwritten in place every step, never grows
static const uint32_t CRUMB_MAGIC = 0xC0FFEE01;
RTC_NOINIT_ATTR static char     crumb[24];
RTC_NOINIT_ATTR static uint32_t crumbMagic;

static void step(const char *s) {
  strlcpy(crumb, s, sizeof(crumb));
  crumbMagic = CRUMB_MAGIC;
}

// how long a tls handshake can stall before the poll counts as a miss
static const uint32_t TLS_HANDSHAKE_S = 15;

// watches the loop task and the led task. longest legit block is a poll: the handshake limit plus
// ~1 min of dns, connect and read timeouts. keep this above that or a stall reboots instead of going stale
static const uint32_t WDT_MS = 2UL * 60UL * 1000UL;
static_assert(WDT_MS >= (TLS_HANDSHAKE_S + 60) * 1000UL, "watchdog would fire mid-handshake");

// ---------- logging ----------

// on native usb `Serial` is false until a host attaches, so with nothing plugged in this is one bool check
// on the uart port there's no way to tell and it always prints, which is still cheap
// each line gets local hh:mm:ss once ntp has synced, uptime (+123s) before that
static void logLine(const char *fmt, ...) {
  if (!Serial) return;
  char buf[256];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(buf, sizeof(buf), fmt, ap);
  va_end(ap);
  time_t t = time(nullptr);
  struct tm tm;
  if (t >= CLOCK_VALID && localtime_r(&t, &tm)) Serial.printf("%02d:%02d:%02d ", tm.tm_hour, tm.tm_min, tm.tm_sec);
  else Serial.printf("+%lus ", (unsigned long)(millis() / 1000));
  Serial.print(buf);
}
#define LOG(...) logLine(__VA_ARGS__)

// record + log a failure. lastErr sticks around until the next one
static void fail(const char *fmt, ...) {
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(lastErr, sizeof(lastErr), fmt, ap);
  va_end(ap);
  lastErrAt = millis();
  LOG("err: %s\n", lastErr);
}

static String ago(uint32_t at) {
  if (!at) return "never";
  uint32_t s = (millis() - at) / 1000;
  char buf[16];
  if (s < 120) snprintf(buf, sizeof(buf), "%lus ago", (unsigned long)s);
  else if (s < 7200) snprintf(buf, sizeof(buf), "%lum ago", (unsigned long)(s / 60));
  else snprintf(buf, sizeof(buf), "%luh ago", (unsigned long)(s / 3600));
  return buf;
}

static const char *resetReason() {
  switch (esp_reset_reason()) {
    case ESP_RST_POWERON:   return "power on";
    case ESP_RST_SW:        return "software (flash, or our wifi reboot)";
    case ESP_RST_PANIC:     return "crash";
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT:       return "watchdog";
    case ESP_RST_BROWNOUT:  return "brownout, check the power supply";
    case ESP_RST_EXT:       return "reset pin";
    default:                return "other";
  }
}

static const char *wifiStatusName(wl_status_t s) {
  switch (s) {
    case WL_CONNECTED:       return "connected";
    case WL_NO_SSID_AVAIL:   return "ssid not found";
    case WL_CONNECT_FAILED:  return "connect failed";
    case WL_CONNECTION_LOST: return "connection lost";
    case WL_DISCONNECTED:    return "disconnected";
    case WL_IDLE_STATUS:     return "idle";
    default:                 return "other";
  }
}

static const char *authName(wifi_auth_mode_t a) {
  switch (a) {
    case WIFI_AUTH_OPEN:            return "open";
    case WIFI_AUTH_WEP:             return "wep";
    case WIFI_AUTH_WPA_PSK:         return "wpa";
    case WIFI_AUTH_WPA2_PSK:        return "wpa2";
    case WIFI_AUTH_WPA_WPA2_PSK:    return "wpa/wpa2";
    case WIFI_AUTH_WPA2_ENTERPRISE: return "wpa2-enterprise (needs eap, not a password)";
    case WIFI_AUTH_WPA3_PSK:        return "wpa3";
    case WIFI_AUTH_WPA2_WPA3_PSK:   return "wpa2/wpa3";
    default:                        return "other";
  }
}

// ---------- led ----------

// the pixel belongs to ledTask, so network work in loop() (tls handshakes, dns, a slow server) never
// freezes the animation. loop() only publishes what to show. nothing else may call writeLed

// mode in the top byte, status color in the low 24 bits, so one atomic word carries both
static std::atomic<uint32_t> ledState{0};
static std::atomic<bool>     ledChecking{false};

static void showLed(LedMode mode, uint32_t rgb = 0) {
  ledState.store(((uint32_t)mode << 24) | (rgb & 0xFFFFFF));
}

static const char *ledModeName(LedMode m) {
  switch (m) {
    case LED_JOINING:      return "white, joining wifi / first check";
    case LED_STALE:        return "stale purple";
    case LED_UNAUTHORIZED: return "purple/red, token rejected or bad response";
    case LED_STATUS:       return "status";
    default:               return "blank";
  }
}

// 0xRRGGBB at level/255
static uint32_t scaleRgb(uint32_t rgb, uint8_t level) {
  uint32_t r = ((rgb >> 16) & 0xFF) * level / 255;
  uint32_t g = ((rgb >> 8) & 0xFF) * level / 255;
  uint32_t b = (rgb & 0xFF) * level / 255;
  return (r << 16) | (g << 8) | b;
}

// per channel a..b, w 0..1
static uint32_t mixRgb(uint32_t a, uint32_t b, float w) {
  uint32_t out = 0;
  for (int shift = 16; shift >= 0; shift -= 8) {
    float ca = (a >> shift) & 0xFF, cb = (b >> shift) & 0xFF;
    out |= (uint32_t)(ca + (cb - ca) * w + 0.5f) << shift;
  }
  return out;
}

static void writeLed(uint32_t rgb) {
  rgbLedWrite(LED_PIN, (rgb >> 16) & 0xFF, (rgb >> 8) & 0xFF, rgb & 0xFF);
}

// frames: each returns this instant's color, already scaled. ledTask mixes and writes

// cubed curve because the led is linear and eyes aren't. a linear ramp at high brightness reads as solid
// holdMs sits at the peak that long. it comes out of the fades, the period stays the same
static float breathPhase(uint32_t periodMs, uint32_t holdMs = 0) {
  uint32_t t = millis() % periodMs, fade = periodMs - holdMs, peak = fade / 2;
  if (t > peak) t = t < peak + holdMs ? peak : t - holdMs;
  float phase = t / (float)fade;
  return 0.5f - 0.5f * cosf(phase * 2.0f * PI);  // 0..1..0
}

static uint32_t breatheFrame(uint32_t rgb, uint32_t periodMs, uint8_t minLevel = 4, uint32_t holdMs = 0) {
  float k = breathPhase(periodMs, holdMs);
  return scaleRgb(rgb, (uint8_t)(minLevel + k * k * k * (BRIGHTNESS - minLevel)));
}

// slow purple breathe = "i'm not getting answers, don't trust me"
static uint32_t staleFrame() {
  return breatheFrame(0x8000FF, 4000);
}

// dim purple swelling to bright red = "server answered and it's wrong", bad token or bad body. serial says which
// hue follows the plain phase so it isn't purple most of the cycle, brightness keeps the cubed curve
static uint32_t unauthorizedFrame() {
  float k = breathPhase(4000);
  uint8_t r = 0x80 + k * (0xFF - 0x80);
  uint8_t b = 0xFF * (1.0f - k);
  return scaleRgb(((uint32_t)r << 16) | b, (uint8_t)(4 + k * k * k * (BRIGHTNESS - 4)));
}

static uint32_t modeFrame(LedMode mode, uint32_t rgb) {
  switch (mode) {
    case LED_JOINING:      return breatheFrame(0xFFFFFF, 2000);  // quicker white breathe
    case LED_STALE:        return staleFrame();
    case LED_UNAUTHORIZED: return unauthorizedFrame();
    // 50-100% breathe with a short hold at the top, so it reads as alive, not a different state
    case LED_STATUS:       return breatheFrame(rgb, 6000, BRIGHTNESS / 2, 300);
    default:               return 0x000000;
  }
}

static void ledTask(void *) {
  esp_task_wdt_add(NULL);   // a stuck led task reboots too
  bool     pulsing = false; // check indicator on
  bool     ending  = false; // check finished, playing out the last pulse
  uint32_t from    = 0;     // when the indicator started
  uint32_t until   = 0;     // when it stops, once ending
  for (;;) {
    esp_task_wdt_reset();
    uint32_t now = millis();
    if (ledChecking.load()) {
      if (!pulsing) {
        pulsing = true;
        from = now;
      }
      ending = false;
    } else if (pulsing && !ending) {
      // stop on a whole pulse so it never snaps back mid-fade, and never before CHECK_PULSES
      uint32_t pulses = (now - from) / CHECK_PULSE_MS + 1;
      until = from + (pulses < CHECK_PULSES ? CHECK_PULSES : pulses) * CHECK_PULSE_MS;
      ending = true;
    }
    if (ending && (int32_t)(now - until) >= 0) pulsing = ending = false;

    uint32_t s = ledState.load();
    uint32_t frame = modeFrame((LedMode)(s >> 24), s & 0xFFFFFF);
    if (pulsing) {
      // cosine 0..1..0 each pulse, so it leaves and lands on the status color smoothly
      float phase = ((now - from) % CHECK_PULSE_MS) / (float)CHECK_PULSE_MS;
      float w = 0.5f - 0.5f * cosf(phase * 2.0f * PI);
      frame = mixRgb(frame, scaleRgb(CHECK_COLOR, BRIGHTNESS * 3 / 5), w);
    }
    writeLed(frame);
    vTaskDelay(pdMS_TO_TICKS(20));
  }
}

// what loop() wants shown, from the poll state
static void publishLed() {
  // a wrong answer is definitive, show it right away instead of waiting out FAILS_TO_STALE
  if (badAnswer) showLed(LED_UNAUTHORIZED);
  else if (haveColor && failCount < FAILS_TO_STALE) showLed(LED_STATUS, currentColor);
  else if (!haveColor && failCount == 0) showLed(LED_JOINING);  // booting, first answer not in yet
  else showLed(LED_STALE);
}

static void IRAM_ATTR onCheckButton() {
  checkRequested = true;
}

// full snapshot, printed when a monitor attaches and every DIAG_MS after
static void printDiag() {
  LOG("---- diag: up %lus, last boot: %s\n", (unsigned long)(millis() / 1000), resetReason());
  if (WiFi.status() == WL_CONNECTED) {
    LOG("wifi: %s, rssi %d dBm, ch %d, bssid %s\n",
        WIFI_SSID, WiFi.RSSI(), WiFi.channel(), WiFi.BSSIDstr().c_str());
    LOG("net:  ip %s, gw %s, mask %s, dns %s\n",
        WiFi.localIP().toString().c_str(), WiFi.gatewayIP().toString().c_str(),
        WiFi.subnetMask().toString().c_str(), WiFi.dnsIP(0).toString().c_str());
  } else {
    LOG("wifi: %s, %s, down since %s\n", WIFI_SSID, wifiStatusName(WiFi.status()), ago(wifiLostAt).c_str());
  }
  LOG("mac:  %s, hostname %s\n", WiFi.macAddress().c_str(), DEVICE_HOSTNAME);
  LOG("api:  %s://%s:%d, %lu ok / %lu failed, last ok %s, %u misses in a row\n",
      API_HTTPS ? "https" : "http", API_HOST, API_PORT,
      (unsigned long)pollsOk, (unsigned long)pollsFailed, ago(lastOkAt).c_str(), failCount);
  uint32_t since = millis() - lastPoll;
  LOG("next: poll in %lus, server pace every %lus\n",
      (unsigned long)(since >= nextPollIn ? 0 : (nextPollIn - since) / 1000), (unsigned long)(pollMs / 1000));
  uint32_t led = ledState.load();
  LedMode mode = (LedMode)(led >> 24);
  if (mode == LED_STATUS) LOG("led:  status %06lX\n", (unsigned long)(led & 0xFFFFFF));
  else LOG("led:  %s\n", ledModeName(mode));
  // min free dropping across dumps = leak. stack numbers are what's left of each task's, in bytes
  LOG("mem:  heap free %lu, min %lu, largest block %lu, stack left loop %lu led %lu\n",
      (unsigned long)ESP.getFreeHeap(), (unsigned long)ESP.getMinFreeHeap(),
      (unsigned long)ESP.getMaxAllocHeap(), (unsigned long)uxTaskGetStackHighWaterMark(NULL),
      (unsigned long)(ledTaskHandle ? uxTaskGetStackHighWaterMark(ledTaskHandle) : 0));
  LOG("last err: %s (%s)\n----\n", lastErr, ago(lastErrAt).c_str());
}

// ---------- network ----------

// runs on the wifi event task, so keep it to logging
static void onWifiEvent(WiFiEvent_t event, WiFiEventInfo_t info) {
  static uint8_t  lastReason  = 0;
  static uint32_t lastDropLog = 0;
  static uint32_t drops       = 0;

  switch (event) {
    case ARDUINO_EVENT_WIFI_STA_CONNECTED:
      LOG("wifi: associated, ch %u\n", info.wifi_sta_connected.channel);
      break;
    case ARDUINO_EVENT_WIFI_STA_GOT_IP:
      LOG("wifi: got ip %s, gw %s, dns %s, rssi %d dBm\n",
          WiFi.localIP().toString().c_str(), WiFi.gatewayIP().toString().c_str(),
          WiFi.dnsIP(0).toString().c_str(), WiFi.RSSI());
      lastReason = 0;
      drops = 0;
      break;
    case ARDUINO_EVENT_WIFI_STA_DISCONNECTED: {
      // fires on every reconnect attempt, only speak up when the reason changes or every 30s
      uint8_t r = info.wifi_sta_disconnected.reason;
      drops++;
      if (r != lastReason || millis() - lastDropLog > 30000) {
        fail("wifi down: reason %u %s (%lu attempts)", r,
             WiFi.disconnectReasonName((wifi_err_reason_t)r), (unsigned long)drops);
        lastReason = r;
        lastDropLog = millis();
      }
      break;
    }
    default:
      break;
  }
}

// is the ssid even visible from here? the s3 is 2.4ghz only, so a 5ghz-only iot ssid looks like this
static void reportScan() {
  int n = WiFi.scanNetworks();
  bool seen = false;
  for (int i = 0; i < n; i++) {
    if (WiFi.SSID(i) != WIFI_SSID) continue;
    seen = true;
    LOG("scan: %s visible, rssi %d dBm, ch %ld, auth %s\n",
        WIFI_SSID, WiFi.RSSI(i), (long)WiFi.channel(i), authName(WiFi.encryptionType(i)));
  }
  if (!seen) fail("wifi: %s not visible among %d networks (5ghz-only or hidden?)", WIFI_SSID, n);
  WiFi.scanDelete();
}

static void connectWifi() {
  WiFi.mode(WIFI_STA);
  WiFi.setHostname(DEVICE_HOSTNAME);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  // iot networks often want the mac registered, so print it up front
  LOG("wifi: connecting to %s as %s, mac %s\n", WIFI_SSID, DEVICE_HOSTNAME, WiFi.macAddress().c_str());

  showLed(LED_JOINING);
  uint32_t start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 20000) {
    esp_task_wdt_reset();
    delay(50);
  }
  if (WiFi.status() == WL_CONNECTED) {
    LOG("wifi: up in %lums\n", (unsigned long)(millis() - start));
  } else {
    fail("wifi: no connection after 20s, %s", wifiStatusName(WiFi.status()));
    reportScan();
  }
}

// cert validity checks need a real clock; guest nets sometimes block ntp, so don't hang on it
static void syncClock() {
  step("ntp");
  configTzTime(LOG_TZ, "pool.ntp.org", "time.nist.gov");
  uint32_t start = millis();
  time_t now = time(nullptr);
  while (now < CLOCK_VALID && millis() - start < 10000) {
    delay(250);
    now = time(nullptr);
  }
  if (now >= CLOCK_VALID) LOG("ntp: synced\n");
  else fail("ntp: no sync after 10s, udp 123 blocked? tls may fail");
}

static bool parseHex(const String &s, uint32_t &out) {
  if (s.length() != 6) return false;
  for (size_t i = 0; i < 6; i++) {
    if (!isxdigit((unsigned char)s[i])) return false;
  }
  out = strtoul(s.c_str(), nullptr, 16);
  return true;
}

static bool pollStatus() {
  uint32_t t0 = millis();

  // resolve separately so "dns is broken" and "can't reach the server" look different
  IPAddress addr;
  step("poll:dns");
  if (!WiFi.hostByName(API_HOST, addr)) {
    fail("dns: can't resolve %s via %s", API_HOST, WiFi.dnsIP(0).toString().c_str());
    return false;
  }
  LOG("poll: %s -> %s:%d, rssi %d dBm\n", API_HOST, addr.toString().c_str(), API_PORT, WiFi.RSSI());

#if API_HTTPS
  WiFiClientSecure client;
  client.setHandshakeTimeout(TLS_HANDSHAKE_S);  // seconds, not ms
  #if INSECURE_TLS
  client.setInsecure();  // poc only, don't ship this
  #else
  client.setCACert(ROOT_CAS);
  #endif
#else
  WiFiClient client;  // dev only, token goes over the wire in the clear
#endif

  HTTPClient http;
  http.setTimeout(10000);
  http.setConnectTimeout(5000);
  // http/1.0 + no reuse = no chunked body and the server closes when done,
  // so reading the response can't sit on a kept-alive socket
  http.useHTTP10(true);
  http.setReuse(false);
  // /2 = honors x-poll. the server uses it to know how often to expect this light
  http.setUserAgent("office-light/2");
  if (!http.begin(client, API_HOST, API_PORT, "/api/status", API_HTTPS)) {
    fail("http: begin failed");
    return false;
  }
  http.addHeader("Authorization", String("Bearer ") + DEVICE_TOKEN);
  static const char *KEEP_HEADERS[] = {"x-poll"};
  http.collectHeaders(KEEP_HEADERS, 1);

  step("poll:get");
  int code = http.GET();
  step("poll:body");
  char tlsErr[100] = "";
#if API_HTTPS
  if (code < 0) client.lastError(tlsErr, sizeof(tlsErr));  // mbedtls detail, e.g. cert verify failed
#endif
  String body = code > 0 ? http.getString() : String();
  String pollHeader = http.header("x-poll");
  step("poll:end");
  http.end();
  body.trim();
  unsigned long ms = millis() - t0;

  if (code < 0) {
    // resolved but couldn't connect: firewall, client isolation, or wrong port
    fail("http: no response from %s:%d, %s%s%s (%lums)", addr.toString().c_str(), API_PORT,
         HTTPClient::errorToString(code).c_str(), tlsErr[0] ? ", tls: " : "", tlsErr, ms);
    return false;
  }
  // only a real answer from the server changes this, a network blip shouldn't hide a bad token
  badAnswer = code == 401;
  if (badAnswer) {
    fail("http: 401, token rejected. make a new one on the people page (%lums)", ms);
    return false;
  }
  if (code != 200) {
    fail("http: %d %s (%lums)", code, body.c_str(), ms);
    return false;
  }

  uint32_t color;
  if (!parseHex(body, color)) {
    badAnswer = true;  // same led as a bad token
    fail("http: bad body '%s'", body.c_str());
    return false;
  }

  // seconds until the next check. missing or junk = the default, anything else clamped
  long secs = pollHeader.toInt();
  uint32_t askMs = (secs > 0 && secs <= 86400L) ? (uint32_t)secs * 1000UL : DEFAULT_POLL_MS;
  pollMs = askMs < MIN_POLL_MS ? MIN_POLL_MS : askMs > MAX_POLL_MS ? MAX_POLL_MS : askMs;

  LOG("poll: ok %06lX in %lums\n", (unsigned long)color, ms);
  currentColor = color;
  haveColor = true;
  lastOkAt = millis();
  return true;
}

// ---------- main ----------

void setup() {
  // watchdog before anything slow. a hang in loop() or the led task reboots after WDT_MS
  // instead of freezing the light forever. idle_core_mask 0 = only watch tasks we add
  esp_task_wdt_config_t wdt = { .timeout_ms = WDT_MS, .idle_core_mask = 0, .trigger_panic = true };
  if (esp_task_wdt_reconfigure(&wdt) != ESP_OK) esp_task_wdt_init(&wdt);
  esp_task_wdt_add(NULL);

  // the led task owns the pixel from here, which also blanks whatever color a reset left latched
  // same core as loop() at a higher priority: it preempts a cpu-bound tls handshake, and stays off the wifi core
  xTaskCreatePinnedToCore(ledTask, "led", 4096, nullptr, 2, &ledTaskHandle, ARDUINO_RUNNING_CORE);

#if ARDUINO_USB_CDC_ON_BOOT && ARDUINO_USB_MODE
  Serial.setTxBufferSize(2048);  // default 256 truncates the diag dump, must be set before begin
#endif
  Serial.begin(115200);
#if ARDUINO_USB_CDC_ON_BOOT && ARDUINO_USB_MODE
  Serial.setTxTimeoutMs(0);  // host attached but no monitor open shouldn't stall the led
  // usb re-enumerates on every reset, give the monitor a moment to reattach so boot logs aren't lost
  for (uint32_t t = millis(); !Serial && millis() - t < 3000;) delay(10);
#endif
  delay(200);
  LOG("office-light boot, last reset: %s, api %s://%s:%d\n",
      resetReason(), API_HTTPS ? "https" : "http", API_HOST, API_PORT);

  // after a hang or crash, say where the last run was stuck. read before step() overwrites it
  esp_reset_reason_t why = esp_reset_reason();
  bool abnormal = why == ESP_RST_TASK_WDT || why == ESP_RST_INT_WDT || why == ESP_RST_WDT || why == ESP_RST_PANIC;
  if (abnormal && crumbMagic == CRUMB_MAGIC) {
    crumb[sizeof(crumb) - 1] = '\0';  // rtc ram is untrusted after a crash
    fail("previous run reset by %s while in: %s", resetReason(), crumb);
  }
  step("boot");

  pinMode(CHECK_BUTTON_PIN, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(CHECK_BUTTON_PIN), onCheckButton, FALLING);

  WiFi.onEvent(onWifiEvent);
  connectWifi();
}

void loop() {
  esp_task_wdt_reset();
  uint32_t now = millis();

  // snapshot as soon as a monitor attaches, then once a minute while it stays
  bool serialNow = (bool)Serial;
  if (serialNow && (!serialWas || now - lastDiag >= DIAG_MS)) {
    lastDiag = now;
    step("diag");
    printDiag();
  }
  serialWas = serialNow;

  if (checkRequested) {
    checkRequested = false;
    LOG("button: check now\n");
    nextPollIn = 0;
  }

  if (WiFi.status() != WL_CONNECTED) {
    if (!wifiLostAt) wifiLostAt = now ? now : 1;
    if (now - wifiLostAt > WIFI_REBOOT_MS) {
      LOG("wifi: gone too long, rebooting\n");
      Serial.flush();
      ESP.restart();
    }
    showLed(LED_STALE);
    step("wifi:reconnect");
    WiFi.reconnect();  // esp-idf does most of this anyway, belt and suspenders
    // reconnect drops a link that's still waiting on dhcp, so leave it time to get an ip
    // the led task keeps animating on its own
    step("wifi:backoff");
    for (uint32_t t = millis(); millis() - t < WIFI_RETRY_MS;) {
      esp_task_wdt_reset();
      delay(20);
    }
    return;
  }
  wifiLostAt = 0;
  publishLed();

  // first time we have wifi, boot may have come up without it
  if (!clockTried) {
    clockTried = true;
    syncClock();
  }

  if (now - lastPoll >= nextPollIn) {
    lastPoll = now;
    ledChecking.store(true);
    bool ok = pollStatus();
    ledChecking.store(false);
    checkRequested = false;  // a press during the check (or its bounce) is already answered
    if (ok) {
      pollsOk++;
      failCount = 0;
      nextPollIn = pollMs;
    } else {
      pollsFailed++;
      if (failCount < 255) failCount++;
      nextPollIn = RETRY_MS;
    }
    LOG("poll: next in %lus\n", (unsigned long)(nextPollIn / 1000));
  }

  publishLed();

  step("idle");
  delay(20);
}
