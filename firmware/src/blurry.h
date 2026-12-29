#pragma once
#include <cstdint>
#include <string>
#include <vector>

// Reads a UPC-A that is too blurred for the usual reader, whose bars have run together. It works
// backwards: it looks for the one code that, blurred, looks most like the picture.
namespace blurry {

// Each line runs across the bars and is the sum of STEP rows of pixels, one line after another.
struct Strips {
  static constexpr int STEP = 8;
  int length = 0, count = 0;
  std::vector<uint16_t> sums;
  const uint16_t *line(int i) const { return &sums[i * length]; }
};

// Returns 12 digits, or nothing unless separate parts of the barcode agree on them.
// Gives up once `outOfTime` says so.
std::string upc(const Strips &strips, bool (*outOfTime)() = nullptr);

// For tests and tuning.
struct Fit {
  float start = 0, module = 0, curve = 0, blur = 0;  // pixels, pixels, pixels, modules
  float error = 9, rival = 9;  // what the best code, and the next best, leave unexplained
  uint64_t code = 0;           // as a 12-digit number
};
extern std::vector<Fit> lastFits;

}  // namespace blurry
