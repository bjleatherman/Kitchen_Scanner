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
// D2 is spare. D8 to D10 are shared with the microSD slot.

constexpr int LIGHT_COUNT = 8;
constexpr uint32_t SCANNER_BAUD = 9600;

constexpr const char *FIRMWARE_VERSION = "0.1.0";

// Scans waiting for Wi-Fi are held in memory, photos included, and are lost if power is cut.
constexpr int MAX_QUEUED_SCANS = 24;
constexpr uint32_t CHECK_IN_EVERY_MS = 60 * 1000;
