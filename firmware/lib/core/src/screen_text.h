#pragma once
#include <array>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>

#include "small_font.h"

// What the optional debug screen shows: 8 lines of 21 characters on 128 x 64 dots.
struct ScreenText {
  static constexpr int LINES = 8, COLUMNS = 21, WIDTH = 128;
  using Lines = std::array<std::string, LINES>;
  // As the screen wants it: 8 rows of 128 columns, each byte 8 dots high with the lowest bit on top.
  using Dots = std::array<uint8_t, WIDTH * LINES>;

  // The first line is dark on light.
  static void draw(const Lines &lines, Dots &dots) {
    dots.fill(0);
    for (int y = 0; y < LINES; y++) {
      uint8_t *row = &dots[y * WIDTH];
      for (int i = 0; i < int(lines[y].size()) && i < COLUMNS; i++) {
        const unsigned char c = lines[y][i];
        memcpy(row + 1 + i * 6, SMALL_FONT[(c < 32 || c > 126 ? '?' : c) - 32], 5);
      }
      for (int x = 0; y == 0 && x < WIDTH; x++) row[x] = ~row[x];
    }
  }
};

struct ScreenInfo {
  std::string state;  // what it's doing now
  bool wifi = false;
  int signal = 0;  // dBm
  bool hasDistance = false;
  int mm = -1;  // -1 is nothing in range
  bool module = false;
  const char *camera = "none";
  int lens = -1;  // -1 when it can't be moved, or hasn't been
  unsigned long sharpness = 0;
  std::string code;    // last barcode read
  std::string result;  // and what became of it
  int waiting = 0;     // scans not sent yet
  std::string address, version;

  ScreenText::Lines lines(uint64_t now) const {
    char text[ScreenText::LINES][40] = {};
    snprintf(text[0], sizeof text[0], "%s", state.c_str());
    if (wifi) snprintf(text[1], sizeof text[1], "Wi-Fi %d dBm", signal);
    else snprintf(text[1], sizeof text[1], "No Wi-Fi");
    if (!hasDistance) snprintf(text[2], sizeof text[2], "No distance sensor");
    else if (mm < 0) snprintf(text[2], sizeof text[2], "Distance: nothing");
    else snprintf(text[2], sizeof text[2], "Distance %d mm", mm);
    snprintf(text[3], sizeof text[3], "Module %s Cam %s", module ? "ok" : "--", camera);
    if (lens < 0) snprintf(text[4], sizeof text[4], "Sharpness %lu", sharpness);
    else snprintf(text[4], sizeof text[4], "Lens %d Sharp %lu", lens, sharpness);
    snprintf(text[5], sizeof text[5], "%s", code.empty() ? "No barcode yet" : code.c_str());
    snprintf(text[6], sizeof text[6], "%s", result.c_str());
    // They take turns on the last line, which is too short for all.
    if (waiting) snprintf(text[7], sizeof text[7], "%d waiting to send", waiting);
    else if (now / 4000 % 2 && !address.empty()) snprintf(text[7], sizeof text[7], "%s", address.c_str());
    else snprintf(text[7], sizeof text[7], "Firmware %s", version.c_str());
    ScreenText::Lines all;
    for (int i = 0; i < ScreenText::LINES; i++) all[i] = text[i];
    return all;
  }
};
