#pragma once
// Copy to secrets.h and fill in. secrets.h is ignored by git; never commit it.

#define WIFI_SSID "your network"
#define WIFI_PASSWORD "your password"

// No slash at the end. For local work use your computer's address, such as
// "http://192.168.1.20:8787". Plain http sends the token unencrypted, so only at home.
#define SITE_URL "https://kitchen-scanner.example.workers.dev"

// The same value as the site's DEVICE_TOKEN.
#define DEVICE_TOKEN ""
