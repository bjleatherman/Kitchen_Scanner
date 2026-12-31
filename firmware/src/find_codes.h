#pragma once
#include <cstdint>
#include <vector>

#include "blurry.h"

// Finds where in a picture the bars of a barcode might be, and which way they run, so that only
// that part has to be searched and it can be turned upright first.
namespace find_codes {

// Pixels of the full picture. `angle` is the direction across the bars, in radians.
struct Place {
  float x, y, angle;
  float across, along;  // size, with some room to spare
  float weight;         // how much bar there is, to compare places
};

// Where a QR or DataMatrix code might be.
struct Box {
  int left, top, width, height;
  float weight;
};

struct Found {
  std::vector<Place> bars;
  std::vector<Box> squares;
};

// `small` is the picture made `scale` times smaller. The likeliest places come first.
Found find(const uint8_t *small, int width, int height, int scale);

// A quick count of the bars and gaps in a place.
int countBars(const uint8_t *gray, int width, int height, Place place);

// Cuts a place out of the full picture, turned so that each line runs across the bars.
blurry::Strips cut(const uint8_t *gray, int width, int height, Place place);

}  // namespace find_codes
