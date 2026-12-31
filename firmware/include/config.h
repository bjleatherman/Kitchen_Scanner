#pragma once
#include <cstdint>

// Pins, from the wiring table. Proposed, not yet tested on hardware.
constexpr int PIN_DISTANCE_INT = 1;  // D0
constexpr int PIN_SCANNER_TX = 2;    // D1, the scanner talks, the board listens
constexpr int PIN_SCANNER_RX = 4;    // D3, the board talks, the scanner listens
constexpr int PIN_I2C_SDA = 5;       // D4
constexpr int PIN_I2C_SCL = 6;       // D5
constexpr int PIN_BUZZER = 43;       // D6
constexpr int PIN_LIGHTS = 44;       // D7
constexpr int PIN_BOOT_BUTTON = 0;   // on the board: a short press takes a photo, holding it starts setup
constexpr int PIN_BOARD_LED = 21;    // on the board, lit when low; used by the camera build
constexpr int PIN_PHOTO_BUTTON = 3;  // D2, optional: a button between it and GND, the same as a short press
// D8 to D10 are shared with the microSD slot.

constexpr int LIGHT_COUNT = 8;
// True for an RGBW stick, false for a plain RGB one. Wrong either way, the colors come out mixed;
// an RGBW stick set as RGB also leaves the last two lights dark.
constexpr bool LIGHTS_HAVE_WHITE = true;
constexpr uint32_t IDLE_LIGHTS_MS = 45 * 1000;  // then they go off, until something is held up
constexpr uint32_t SCANNER_BAUD = 9600;

// The same for every scanner. Whose account it belongs to comes from pairing, so no build
// holds a secret. Override it to test against your own computer; see docs/setup.md.
#ifndef SITE_URL
#define SITE_URL "https://grocery-scanner.app"
#endif

// Scans waiting for Wi-Fi are held in memory, photos included, and are lost if power is cut.
constexpr int MAX_QUEUED_SCANS = 24;
constexpr uint32_t CHECK_IN_EVERY_MS = 5 * 60 * 1000;
constexpr uint32_t HOLD_FOR_SETUP_MS = 3000;
constexpr uint32_t HOLD_FOR_RESTART_MS = 10000;  // only the button on D2
