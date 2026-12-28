#pragma once
#include <string>

// Turns scanner text into the standard barcode: 13 digits, or 14 for a case code.
// Returns an empty string for anything that is not a product code, such as a marketing QR code.
// Must behave the same as site/src/barcode.ts. Both are tested on shared/barcode-vectors.tsv.
std::string parseBarcode(const std::string &raw);
