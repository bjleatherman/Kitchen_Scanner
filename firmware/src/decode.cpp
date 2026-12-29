#ifdef CAMERA_READER
#include "decode.h"

#include <ReadBarcode.h>

#include "barcode.h"

namespace decode {
namespace {

using ZXing::BarcodeFormat;

Read firstProduct(const ZXing::ImageView &image, const ZXing::ReaderOptions &options, bool sure) {
  for (const auto &found : ZXing::ReadBarcodes(image, options)) {
    const std::string gtin = parseBarcode(found.text());
    if (!gtin.empty()) return {gtin, sure};
  }
  return {};
}

ZXing::ReaderOptions common() {
  return ZXing::ReaderOptions().setTryDownscale(false).setTryInvert(false);
}

}  // namespace

Read stripes(const uint8_t *gray, int width, int height) {
  static const auto options = common()
                                  .setFormats(BarcodeFormat::UPCA | BarcodeFormat::UPCE | BarcodeFormat::EAN13 |
                                              BarcodeFormat::EAN8)
                                  .setTryHarder(false)
                                  .setTryRotate(true)
                                  .setMinLineCount(3)
                                  .setMaxNumberOfSymbols(1);
  return firstProduct({gray, width, height, ZXing::ImageFormat::Lum}, options, false);
}

Read squares(const uint8_t *gray, int width, int height, int rowBytes) {
  static const auto options = common()
                                  .setFormats(BarcodeFormat::QRCode | BarcodeFormat::DataMatrix)
                                  .setTryHarder(true)
                                  .setTryRotate(true)  // only DataMatrix needs this
                                  .setMaxNumberOfSymbols(4);
  return firstProduct({gray, width, height, ZXing::ImageFormat::Lum, rowBytes}, options, true);
}

}  // namespace decode
#endif
