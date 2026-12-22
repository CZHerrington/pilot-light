// led test
// runs the onboard ws2812 through everything it can do at full brightness, then loops
// boot button = skip to the next effect. serial monitor at 115200 names each one as it starts
// same board as status_light: esp32-s3 devkitc-1, arduino-esp32 core 3.x. no wifi, no secrets

#include <math.h>

// same pin logic as status_light. 48 on most s3 devkitc-1 boards, 38 on rev 1.1
#ifndef LED_PIN
  #ifdef RGB_BUILTIN
    #define LED_PIN RGB_BUILTIN
  #else
    #define LED_PIN 48
  #endif
#endif

#if ESP_ARDUINO_VERSION_MAJOR < 3
  #define rgbLedWrite neopixelWrite
#endif

#define SKIP_BUTTON_PIN 0
static const uint32_t FRAME_MS = 10;  // 100 fps, a single pixel write is ~30us

// ---------- color helpers ----------

static uint8_t c8(float v) {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return (uint8_t)(v + 0.5f);
}

static uint32_t rgb(float r, float g, float b) {
  return ((uint32_t)c8(r) << 16) | ((uint32_t)c8(g) << 8) | c8(b);
}

static float chR(uint32_t c) { return (c >> 16) & 0xFF; }
static float chG(uint32_t c) { return (c >> 8) & 0xFF; }
static float chB(uint32_t c) { return c & 0xFF; }

static uint32_t scale(uint32_t c, float k) {
  return rgb(chR(c) * k, chG(c) * k, chB(c) * k);
}

// per channel a..b, w 0..1
static uint32_t mix(uint32_t a, uint32_t b, float w) {
  return rgb(chR(a) + (chR(b) - chR(a)) * w,
             chG(a) + (chG(b) - chG(a)) * w,
             chB(a) + (chB(b) - chB(a)) * w);
}

// push the brightest channel to 255. a straight red->green blend sags to 808000 halfway,
// this keeps every in-between color at full output
static uint32_t maxOut(uint32_t c) {
  float m = fmaxf(chR(c), fmaxf(chG(c), chB(c)));
  if (m < 1) return c;
  return scale(c, 255.0f / m);
}

// h 0..1 wraps, s and v 0..1. at v=1 one channel is always 255
static uint32_t hsv(float h, float s, float v) {
  h -= floorf(h);
  float x = h * 6.0f;
  int i = (int)x;
  float f = x - i;
  float p = v * (1 - s), q = v * (1 - s * f), t = v * (1 - s * (1 - f));
  float r, g, b;
  switch (i % 6) {
    case 0:  r = v; g = t; b = p; break;
    case 1:  r = q; g = v; b = p; break;
    case 2:  r = p; g = v; b = t; break;
    case 3:  r = p; g = q; b = v; break;
    case 4:  r = t; g = p; b = v; break;
    default: r = v; g = p; b = q; break;
  }
  return rgb(r * 255, g * 255, b * 255);
}

static float ease(float t) { return t * t * (3 - 2 * t); }  // smoothstep 0..1

// the led is linear, eyes aren't. fades through gamma look even instead of jumping off black
static float gamma22(float x) { return powf(x, 2.2f); }

static float rand01() { return random(0, 10001) / 10000.0f; }

// ---------- effects ----------
// each gets ms since it started and start=true on its first frame, returns this frame's 0xRRGGBB

// hard cuts through the basics. if red shows green, the color order is wrong for this board
static uint32_t fxPrimaries(uint32_t ms, bool start) {
  static const uint32_t COLORS[] = {0xFF0000, 0x00FF00, 0x0000FF, 0xFFFFFF, 0x00FFFF, 0xFF00FF, 0xFFFF00};
  static const char *NAMES[] = {"red", "green", "blue", "white", "cyan", "magenta", "yellow"};
  static int last;
  if (start) last = -1;
  int i = (ms / 1200) % 7;
  if (i != last) {
    last = i;
    Serial.printf("  %s\n", NAMES[i]);
  }
  return COLORS[i];
}

static uint32_t fxRainbowSlow(uint32_t ms, bool) { return hsv(ms / 8000.0f, 1, 1); }
static uint32_t fxRainbowFast(uint32_t ms, bool) { return hsv(ms / 1200.0f, 1, 1); }

// hold each color, then an eased glide to the next one at full output the whole way
static uint32_t fxPaletteFade(uint32_t ms, bool) {
  static const uint32_t P[] = {0xFF0000, 0xFF5000, 0xFFC000, 0x00FF00, 0x00FFB0,
                               0x0000FF, 0x7000FF, 0xFF00A0, 0xFFFFFF};
  const uint32_t N = sizeof(P) / sizeof(P[0]), HOLD = 500, FADE = 1000;
  uint32_t i = (ms / (HOLD + FADE)) % N, t = ms % (HOLD + FADE);
  if (t < HOLD) return P[i];
  return maxOut(mix(P[i], P[(i + 1) % N], ease((t - HOLD) / (float)FADE)));
}

// black to full and back, gamma corrected so the dark end doesn't snap. new color each breath
static uint32_t fxBreathe(uint32_t ms, bool) {
  static const uint32_t C[] = {0xFF0000, 0x00FF00, 0x0000FF, 0xFFFFFF};
  const uint32_t PERIOD = 3000;
  float k = 0.5f - 0.5f * cosf((ms % PERIOD) / (float)PERIOD * 2 * PI);
  return scale(C[(ms / PERIOD) % 4], gamma22(k));
}

// lub-dub, ~66 bpm
static uint32_t fxHeartbeat(uint32_t ms, bool) {
  uint32_t t = ms % 900;
  float v = expf(-(float)t / 70.0f);
  if (t >= 220) v += 0.7f * expf(-(float)(t - 220) / 90.0f);
  return scale(0xFF0000, fminf(v, 1.0f));
}

// random targets, eased toward. dimmer flickers also go redder, like a real flame
static uint32_t fxFire(uint32_t ms, bool start) {
  static float flick, target;
  static uint32_t nextAt;
  if (start) { flick = target = 0.85f; nextAt = 0; }
  if (ms >= nextAt) {
    target = 0.45f + 0.55f * rand01();
    nextAt = ms + random(40, 160);
  }
  flick += (target - flick) * 0.25f;
  float r = 255 * flick;
  return rgb(r, r * (0.12f + 0.28f * flick), 0);
}

// red double flash, blue double flash
static uint32_t fxPolice(uint32_t ms, bool) {
  uint32_t t = ms % 800, h = t % 400;
  bool on = h < 70 || (h >= 120 && h < 190);
  return on ? (t < 400 ? 0xFF0000 : 0x0000FF) : 0x000000;
}

// white strobe sweeping 4 hz -> 20 hz
static uint32_t fxStrobe(uint32_t ms, bool start) {
  static float phase;
  if (start) phase = 0;
  float hz = 4 + 16 * (ms / 5000.0f);
  phase += hz * FRAME_MS / 1000.0f;
  return fmodf(phase, 1.0f) < 0.25f ? 0xFFFFFF : 0x000000;
}

// night sky, then a few ragged white flashes with an afterglow, every couple of seconds
static uint32_t fxLightning(uint32_t ms, bool start) {
  static uint32_t strikeAt, nextFlashAt, flashOnUntil;
  static uint8_t flashes;
  static float glow;
  if (start) { strikeAt = 400; nextFlashAt = flashOnUntil = 0; flashes = 0; glow = 0; }
  if (!flashes && ms >= strikeAt) {
    flashes = random(2, 5);
    nextFlashAt = ms;
  }
  if (flashes && ms >= nextFlashAt) {
    flashOnUntil = ms + random(20, 70);
    nextFlashAt = flashOnUntil + random(40, 140);
    if (--flashes == 0) strikeAt = ms + random(1200, 3500);
  }
  glow = ms < flashOnUntil ? 1.0f : glow * 0.88f;
  return mix(0x000008, 0xFFFFFF, glow);
}

// pop to a random full color, decay toward an ember of it, repeat
static uint32_t fxSparkle(uint32_t ms, bool start) {
  static uint32_t color, at, next;
  if (start || ms >= next) {
    color = hsv(rand01(), 1, 1);
    at = ms;
    next = ms + random(150, 450);
  }
  return scale(color, 0.06f + 0.94f * expf(-(float)(ms - at) / 90.0f));
}

// three sines at unrelated speeds, one per channel, renormalized to full. never repeats
static uint32_t fxPlasma(uint32_t ms, bool) {
  float s = ms / 1000.0f;
  float r = 0.5f + 0.5f * sinf(s * 0.91f);
  float g = 0.5f + 0.5f * sinf(s * 1.37f + 2.1f);
  float b = 0.5f + 0.5f * sinf(s * 0.53f + 4.2f);
  return maxOut(rgb(r * 255, g * 255, b * 255));
}

// drifts green -> teal -> violet with a shimmer on top
static uint32_t fxAurora(uint32_t ms, bool) {
  float s = ms / 1000.0f;
  float h = 0.54f + 0.14f * sinf(s * 0.45f) + 0.07f * sinf(s * 1.1f + 1.0f);
  float v = 0.8f + 0.2f * sinf(s * 3.1f) * sinf(s * 1.7f);
  return hsv(h, 1, v);
}

// black -> deep red -> orange -> warm -> full white, and back down
static uint32_t fxSunrise(uint32_t ms, bool) {
  static const uint32_t STOPS[] = {0x000000, 0xB40A00, 0xFF3C00, 0xFFA028, 0xFFFFFF};
  const uint32_t HALF = 6000;
  float p = (ms % (2 * HALF)) / (float)HALF;
  if (p > 1) p = 2 - p;
  float x = p * 4;
  int i = (int)x;
  if (i >= 4) return STOPS[4];
  return mix(STOPS[i], STOPS[i + 1], x - i);
}

// how fine the dim end is: white at pwm level 1, 2, 3 ... 255
static uint32_t fxSteps(uint32_t ms, bool start) {
  static const uint8_t L[] = {1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 64, 128, 255};
  static int last;
  if (start) last = -1;
  int i = ms / 600;
  if (i > 12) i = 12;
  if (i != last) {
    last = i;
    Serial.printf("  level %u\n", L[i]);
  }
  return rgb(L[i], L[i], L[i]);
}

// white 0 -> 255 straight, a beat of black, then 0 -> 255 through gamma. same length, very different feel
static uint32_t fxRamps(uint32_t ms, bool start) {
  static int last;
  if (start) last = -1;
  int part = ms < 3000 ? 0 : ms < 3400 ? 1 : 2;
  if (part != last) {
    last = part;
    if (part == 0) Serial.printf("  linear\n");
    if (part == 2) Serial.printf("  gamma\n");
  }
  if (part == 0) return scale(0xFFFFFF, ms / 3000.0f);
  if (part == 1) return 0x000000;
  return scale(0xFFFFFF, gamma22(fminf((ms - 3400) / 3000.0f, 1.0f)));
}

// hard cuts between full colors, never the same twice in a row
static uint32_t fxParty(uint32_t ms, bool start) {
  static const uint32_t C[] = {0xFF0000, 0xFF8000, 0xFFFF00, 0x00FF00, 0x00FFFF, 0x0000FF, 0xFF00FF, 0xFFFFFF};
  static int cur;
  static uint32_t next;
  if (start) { cur = 0; next = 0; }
  if (ms >= next) {
    int n;
    do n = random(0, 8); while (n == cur);
    cur = n;
    next = ms + 150;
  }
  return C[cur];
}

static uint32_t fxMaxWhite(uint32_t, bool) { return 0xFFFFFF; }

struct Effect {
  const char *name;
  uint32_t ms;
  uint32_t (*fn)(uint32_t, bool);
};

// trimmed to two. uncomment any line to bring an effect back
static const Effect EFFECTS[] = {
  // {"primaries (check the color order)", 8400,  fxPrimaries},
  // {"rainbow, slow",                     16000, fxRainbowSlow},
  // {"rainbow, fast",                     6000,  fxRainbowFast},
  {"palette crossfade",                 13500, fxPaletteFade},
  // {"breathe, gamma corrected",          12000, fxBreathe},
  // {"heartbeat",                         8000,  fxHeartbeat},
  // {"fire",                              10000, fxFire},
  // {"police",                            8000,  fxPolice},
  // {"strobe sweep 4-20 hz",              5000,  fxStrobe},
  // {"lightning",                         10000, fxLightning},
  {"sparkle",                           8000,  fxSparkle},
  // {"plasma",                            15000, fxPlasma},
  // {"aurora",                            12000, fxAurora},
  // {"sunrise / sunset",                  12000, fxSunrise},
  // {"low-end steps",                     7800,  fxSteps},
  // {"ramps: linear vs gamma",            6400,  fxRamps},
  // {"party",                             5000,  fxParty},
  // {"max white",                         4000,  fxMaxWhite},
};
static const size_t N_EFFECTS = sizeof(EFFECTS) / sizeof(EFFECTS[0]);

// ---------- main ----------

static volatile bool skipRequested = false;

static void IRAM_ATTR onSkipButton() {
  static uint32_t lastPress = 0;
  uint32_t t = millis();
  if (t - lastPress > 250) {  // debounce
    skipRequested = true;
    lastPress = t;
  }
}

static void writeLed(uint32_t c) {
  rgbLedWrite(LED_PIN, (c >> 16) & 0xFF, (c >> 8) & 0xFF, c & 0xFF);
}

void setup() {
  Serial.begin(115200);
#if ARDUINO_USB_CDC_ON_BOOT && ARDUINO_USB_MODE
  Serial.setTxTimeoutMs(0);  // no monitor open shouldn't stall the animation
#endif
  randomSeed(esp_random());
  pinMode(SKIP_BUTTON_PIN, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(SKIP_BUTTON_PIN), onSkipButton, FALLING);
  writeLed(0);
}

void loop() {
  static size_t idx = 0;
  static uint32_t segStart = 0;
  static bool start = true;
  uint32_t now = millis();

  if (skipRequested) {
    skipRequested = false;
    idx = (idx + 1) % N_EFFECTS;
    start = true;
  } else if (!start && now - segStart >= EFFECTS[idx].ms) {
    idx = (idx + 1) % N_EFFECTS;
    start = true;
  }
  if (start) {
    segStart = now;
    Serial.printf("[%u/%u] %s\n", (unsigned)(idx + 1), (unsigned)N_EFFECTS, EFFECTS[idx].name);
  }

  writeLed(EFFECTS[idx].fn(now - segStart, start));
  start = false;
  delay(FRAME_MS);
}
