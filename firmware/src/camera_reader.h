#pragma once
#include <cstdint>
#include <string>

// Reads barcodes with the board's own camera, until the scanner module arrives. Slower and
// fussier than the module: it needs good light, a sharp picture and a steady hand.
// UNTESTED on a real board.
namespace camera_reader {

// Call after camera::begin(). Returns false if memory is short.
bool begin();

// Setup mode instead of begin(): looks only for the site's setup QR code.
bool beginSetup();
bool nextSetup(std::string &code);
// Stops looking, and frees the memory that a secure connection needs. Waits for the last picture.
void stop();

struct Read {
  char gtin[15];
  bool sure;  // see decode.h
};
// Returns true when a picture had a product barcode in it.
bool next(Read &read);

struct Status {
  uint32_t taken = 0;     // since start. Goes up the moment a picture is taken.
  uint32_t pictures = 0;  // since start. Goes up once it has been searched.
  uint32_t lastMs = 0;    // time spent on the last picture
  uint32_t unpackMs = 0;  // the part of that before searching
  uint32_t stripesMs = 0; // the part spent on UPC and EAN
  uint32_t blurMs = 0;    // the part spent on UPCs that are out of focus, if nothing else was found
  uint32_t sharpness = 0; // higher is sharper. Only compare pictures of the same thing.
};
Status status();

}  // namespace camera_reader
