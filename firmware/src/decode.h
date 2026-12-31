#pragma once
#include <cstdint>
#include <string>

#include "blurry.h"
#include "find_codes.h"

// Finds a product barcode in a grayscale picture, using zxing-cpp. Runs on a computer too, so
// test/test_decode.cpp can check it.
namespace decode {

struct Read {
  std::string gtin;  // empty if nothing was found
  // QR and DataMatrix codes carry error correction. UPC and EAN have one check digit, which one
  // blurry read in ten gets past, so they are only sure if the whole barcode looks like the code
  // (blurry::check). Otherwise they need a second look.
  bool sure = false;
};

// The darkest and lightest parts of the middle of the picture, leaving out the odd speck.
struct Range {
  int dark, light;
};
Range middleRange(const uint8_t *gray, int width, int height);

// UPC-A, UPC-E, EAN-13 and EAN-8, straight or sideways.
Read stripes(const uint8_t *gray, int width, int height);

// The same for a dark, grainy or slightly blurred picture. It averages the grain away along the
// bars, so it needs to know if they run up and down or sideways. Tilt it copes with: 5 degrees.
Read stripesInGrain(const uint8_t *gray, int width, int height, bool sideways);

// UPC-A only, when it is too blurred for the others: works out which code, blurred, would look like
// this. Slow, so call it last. Gives up once `outOfTime` says so.
Read stripesInBlur(const uint8_t *gray, int width, int height, bool sideways, bool (*outOfTime)() = nullptr);

Read stripesIn(const blurry::Strips &strips, bool (*outOfTime)() = nullptr);
Read stripesInBlur(const blurry::Strips &strips, bool (*outOfTime)() = nullptr);

// GS1 QR codes and GS1 DataMatrix, the 2D codes that are replacing UPC. Other QR codes are skipped.
// Most of the time goes to DataMatrix, so it can be left out.
Read squares(const uint8_t *gray, int width, int height, int rowBytes, bool dataMatrix = true);
// The same, looking only around one box of the full picture. `half` is the picture at half size.
Read squareIn(const uint8_t *gray, const uint8_t *half, int width, int height, const find_codes::Box &box,
              bool dataMatrix = true);

// Any of the above, wherever it is in the picture and however it is turned. `turn` goes up with each
// picture, to look in different places. Once `outOfTime` says so, it skips the slowest part.
Read search(const uint8_t *gray, const uint8_t *half, int width, int height, unsigned turn, bool (*outOfTime)() = nullptr);

// The site's setup QR code (lib/core/src/setup_code.h), or an empty string.
std::string setupCode(const uint8_t *gray, int width, int height, int rowBytes);

}  // namespace decode
