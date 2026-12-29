#pragma once
#include <cstdint>
#include <string>

// Finds a product barcode in a grayscale picture, using zxing-cpp. Runs on a computer too, so
// test/test_decode.cpp can check it.
namespace decode {

struct Read {
  std::string gtin;  // empty if nothing was found
  // QR and DataMatrix codes carry error correction. UPC and EAN have one check digit, which one
  // blurry read in ten gets past, so they need a second look.
  bool sure = false;
};

// UPC-A, UPC-E, EAN-13 and EAN-8, straight or sideways.
Read stripes(const uint8_t *gray, int width, int height);

// GS1 QR codes and GS1 DataMatrix, the 2D codes that are replacing UPC. Other QR codes are skipped.
Read squares(const uint8_t *gray, int width, int height, int rowBytes);

}  // namespace decode
