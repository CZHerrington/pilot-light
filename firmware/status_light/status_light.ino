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
#define BRIGHTNESS 200  // 0-255

static const uint32_t POLL_MS        = 10UL * 60UL * 1000UL;  // 10 min
static const uint32_t RETRY_MS       = 60UL * 1000UL;         // retry faster after a miss
static const uint8_t  FAILS_TO_STALE = 3;                     // ~3 min of misses before we admit it
static const uint32_t WIFI_REBOOT_MS = 15UL * 60UL * 1000UL;  // no wifi this long -> reboot
static const uint32_t DIAG_MS        = 60UL * 1000UL;         // status dump cadence while a monitor is attached
static const time_t   CLOCK_VALID    = 1700000000;            // anything before late 2023 means ntp hasn't synced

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
static bool     unauthorized = false;  // last http answer was 401, token needs replacing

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

static const uint32_t WDT_MS = 60UL * 1000UL;  // longest legit block is a poll, ~30s worst case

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
  LOG("next: poll in %lus\n", (unsigned long)(since >= nextPollIn ? 0 : (nextPollIn - since) / 1000));
  if (unauthorized) LOG("led:  purple/red, token rejected\n");
  else if (haveColor && failCount < FAILS_TO_STALE) LOG("led:  %06lX\n", (unsigned long)currentColor);
  else LOG("led:  stale purple\n");
  // min free dropping across dumps = leak. stack is what's left of the loop task's, in bytes
  LOG("mem:  heap free %lu, min %lu, largest block %lu, loop stack left %lu\n",
      (unsigned long)ESP.getFreeHeap(), (unsigned long)ESP.getMinFreeHeap(),
      (unsigned long)ESP.getMaxAllocHeap(), (unsigned long)uxTaskGetStackHighWaterMark(NULL));
  LOG("last err: %s (%s)\n----\n", lastErr, ago(lastErrAt).c_str());
}

// ---------- led ----------

static void setLed(uint32_t rgb, uint8_t level = BRIGHTNESS) {
  uint8_t r = ((rgb >> 16) & 0xFF) * level / 255;
  uint8_t g = ((rgb >> 8) & 0xFF) * level / 255;
  uint8_t b = (rgb & 0xFF) * level / 255;
  rgbLedWrite(LED_PIN, r, g, b);
}

// one frame of a breathe up to BRIGHTNESS, call it every ~20ms
// cubed curve because the led is linear and eyes aren't. a linear ramp at high brightness reads as solid
static float breathPhase(uint32_t periodMs) {
  float phase = (millis() % periodMs) / (float)periodMs;
  return 0.5f - 0.5f * cosf(phase * 2.0f * PI);  // 0..1..0
}

static void breathe(uint32_t rgb, uint32_t periodMs, uint8_t minLevel = 4) {
  float k = breathPhase(periodMs);
  setLed(rgb, (uint8_t)(minLevel + k * k * k * (BRIGHTNESS - minLevel)));
}

// slow purple breathe = "i'm not getting answers, don't trust me"
static void renderStale() {
  breathe(0x8000FF, 4000);
}

// dim purple swelling to bright red = "server says my token is bad, make a new one"
// hue follows the plain phase so it isn't purple most of the cycle, brightness keeps the cubed curve
static void renderUnauthorized() {
  float k = breathPhase(4000);
  uint8_t r = 0x80 + k * (0xFF - 0x80);
  uint8_t b = 0xFF * (1.0f - k);
  setLed(((uint32_t)r << 16) | b, (uint8_t)(4 + k * k * k * (BRIGHTNESS - 4)));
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

  uint32_t start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 20000) {
    // quicker white breathe while connecting
    breathe(0xFFFFFF, 2000);
    delay(20);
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
  http.setUserAgent("office-light/1");
  if (!http.begin(client, API_HOST, API_PORT, "/api/status", API_HTTPS)) {
    fail("http: begin failed");
    return false;
  }
  http.addHeader("Authorization", String("Bearer ") + DEVICE_TOKEN);

  step("poll:get");
  int code = http.GET();
  step("poll:body");
  char tlsErr[100] = "";
#if API_HTTPS
  if (code < 0) client.lastError(tlsErr, sizeof(tlsErr));  // mbedtls detail, e.g. cert verify failed
#endif
  String body = code > 0 ? http.getString() : String();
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
  unauthorized = code == 401;
  if (unauthorized) {
    fail("http: 401, token rejected. make a new one on the people page (%lums)", ms);
    return false;
  }
  if (code != 200) {
    fail("http: %d %s (%lums)", code, body.c_str(), ms);
    return false;
  }

  uint32_t color;
  if (!parseHex(body, color)) {
    fail("http: bad body '%s'", body.c_str());
    return false;
  }

  LOG("poll: ok %06lX in %lums\n", (unsigned long)color, ms);
  currentColor = color;
  haveColor = true;
  lastOkAt = millis();
  return true;
}

// ---------- main ----------

void setup() {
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
  setLed(0x000000);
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

  WiFi.onEvent(onWifiEvent);
  connectWifi();

  // watch the loop task: a hang reboots after WDT_MS instead of freezing the light forever
  // idle_core_mask 0 = only watch tasks we add, not the idle tasks
  esp_task_wdt_config_t wdt = { .timeout_ms = WDT_MS, .idle_core_mask = 0, .trigger_panic = true };
  if (esp_task_wdt_reconfigure(&wdt) != ESP_OK) esp_task_wdt_init(&wdt);
  esp_task_wdt_add(NULL);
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

  if (WiFi.status() != WL_CONNECTED) {
    if (!wifiLostAt) wifiLostAt = now ? now : 1;
    if (now - wifiLostAt > WIFI_REBOOT_MS) {
      LOG("wifi: gone too long, rebooting\n");
      Serial.flush();
      ESP.restart();
    }
    step("wifi:reconnect");
    WiFi.reconnect();  // esp-idf does most of this anyway, belt and suspenders
    // keep animating through the 2s backoff instead of one frame per retry
    step("led:nowifi");
    for (uint32_t t = millis(); millis() - t < 2000;) {
      esp_task_wdt_reset();
      renderStale();
      delay(20);
    }
    return;
  }
  wifiLostAt = 0;

  // first time we have wifi, boot may have come up without it
  if (!clockTried) {
    clockTried = true;
    syncClock();
  }

  if (now - lastPoll >= nextPollIn) {
    lastPoll = now;
    if (pollStatus()) {
      pollsOk++;
      failCount = 0;
      nextPollIn = POLL_MS;
    } else {
      pollsFailed++;
      if (failCount < 255) failCount++;
      nextPollIn = RETRY_MS;
    }
    LOG("poll: next in %lus\n", (unsigned long)(nextPollIn / 1000));
  }

  // a 401 is definitive, show it right away instead of waiting out FAILS_TO_STALE
  step("led");
  if (unauthorized) {
    renderUnauthorized();
  } else if (!haveColor || failCount >= FAILS_TO_STALE) {
    renderStale();
  } else {
    // gentle 60-100% breathe so it reads as alive, not a different state
    breathe(currentColor, 6000, BRIGHTNESS * 3 / 5);
  }

  step("idle");
  delay(20);
}
