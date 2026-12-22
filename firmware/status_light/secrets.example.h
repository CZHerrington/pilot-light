#pragma once
// copy to secrets.h and fill in. secrets.h is gitignored
// todo (high priority): wifi values below are real and committed since cd27e79. swapping them for
// placeholders isn't enough, git history has to be rewritten before any push. see README

#define WIFI_SSID       "your-wifi-name"
#define WIFI_PASS       "your-wifi-password"

// host only, no scheme or path
#define API_HOST        "office-lights.vercel.app"

// optional, defaults shown. for `next dev` on the lan: host = your machine's ip,
// API_PORT 3000, API_HTTPS 0
// #define API_PORT        443
// #define API_HTTPS       1

// from the people page in the web app, one per device
#define DEVICE_TOKEN    "paste-token-here"

// shows up in the dhcp table so it-security knows what it's looking at
#define DEVICE_HOSTNAME "office-light-zach"

// 1 skips cert validation. poc only
#define INSECURE_TLS    0

// uncomment if the onboard led isn't on 48
// #define LED_PIN 38
