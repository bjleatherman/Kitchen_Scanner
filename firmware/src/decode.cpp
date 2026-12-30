#ifdef CAMERA_READER
#include "decode.h"

#include <ReadBarcode.h>

#include <algorithm>
#include <vector>

#include "barcode.h"
#include "blurry.h"
#include "setup_code.h"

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

constexpr int STEP = blurry::Strips::STEP;  // pixels between lines. Each line averages twice this many.
constexpr int NEAR = 40;  // pixels each side that set the cut-off between black and white

// Turns a line of sums into black and white, sharpening the edges first. Each pixel is judged
// against its neighbours. The library would use one cut-off for the whole line, which a colored
// package around the label throws off.
void blackAndWhite(const int *line, int length, uint8_t *out) {
  constexpr int MARGIN = 2 * 2 * STEP;  // so that a plain area comes out white, not speckled
  int sum = 0, count = 0;
  for (int i = 0; i < NEAR; i++, count++) sum += line[i];
  for (int i = 0; i < length; i++) {
    if (i + NEAR < length) sum += line[i + NEAR], count++;
    if (i > NEAR) sum -= line[i - NEAR - 1], count--;
    const int sharp = 3 * line[i] - line[std::max(0, i - 2)] - line[std::min(length - 1, i + 2)];
    out[i] = (sharp + MARGIN) * count < sum ? 0 : 255;
  }
}

blurry::Strips sumStrips(const uint8_t *gray, int width, int height, bool sideways) {
  blurry::Strips strips;
  strips.length = sideways ? height : width;
  strips.count = (sideways ? width : height) / STEP;
  strips.sums.resize(strips.count * strips.length);
  for (int y = 0; y < (sideways ? height : strips.count * STEP); y++) {
    const uint8_t *row = gray + y * width;
    if (sideways) {
      for (int s = 0; s < strips.count; s++) {
        int sum = 0;
        for (int i = 0; i < STEP; i++) sum += row[s * STEP + i];
        strips.sums[s * strips.length + y] = sum;
      }
    } else {
      uint16_t *to = &strips.sums[y / STEP * strips.length];
      for (int x = 0; x < width; x++) to[x] += row[x];
    }
  }
  return strips;
}

}  // namespace

Read stripesInGrain(const uint8_t *gray, int width, int height, bool sideways) {
  // Lines run across the bars, so averaging pixels from one line to the next follows the bars and
  // removes grain without blurring them.
  const blurry::Strips strips = sumStrips(gray, width, height, sideways);
  const int length = strips.length, lines = strips.count - 1;

  // Every line twice: as it is, for small codes, and averaged across the bars too, for large ones.
  std::vector<uint8_t> image(2 * lines * length);
  std::vector<int> sharp(length), soft(length);
  for (int i = 0; i < lines; i++) {
    const uint16_t *a = strips.line(i), *b = strips.line(i + 1);
    for (int x = 0; x < length; x++) sharp[x] = a[x] + b[x];
    for (int x = 1; x < length - 1; x++) soft[x] = (sharp[x - 1] + sharp[x] + sharp[x + 1]) / 3;
    soft[0] = sharp[0];
    soft[length - 1] = sharp[length - 1];
    blackAndWhite(sharp.data(), length, &image[2 * i * length]);
    blackAndWhite(soft.data(), length, &image[(2 * i + 1) * length]);
  }
  static const auto options = common()
                                  .setFormats(BarcodeFormat::UPCA | BarcodeFormat::UPCE | BarcodeFormat::EAN13 |
                                              BarcodeFormat::EAN8)
                                  .setTryHarder(true)
                                  .setTryRotate(false)
                                  .setMinLineCount(3)
                                  .setMaxNumberOfSymbols(1);
  return firstProduct({image.data(), length, 2 * lines, ZXing::ImageFormat::Lum}, options, false);
}

Read stripesInBlur(const uint8_t *gray, int width, int height, bool sideways, bool (*outOfTime)()) {
  const std::string digits = blurry::upc(sumStrips(gray, width, height, sideways), outOfTime);
  return {digits.empty() ? "" : "0" + digits, false};
}

Range middleRange(const uint8_t *gray, int width, int height) {
  int counts[256] = {}, total = 0;
  for (int y = height / 4; y < height * 3 / 4; y += 4) {
    for (int x = width / 4; x < width * 3 / 4; x += 4, total++) counts[gray[y * width + x]]++;
  }
  Range range{0, 255};
  for (int seen = counts[0]; seen < total / 50 && range.dark < 255;) seen += counts[++range.dark];
  for (int seen = counts[255]; seen < total / 50 && range.light > 0;) seen += counts[--range.light];
  return range;
}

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

std::string setupCode(const uint8_t *gray, int width, int height, int rowBytes) {
  static const auto options = common().setFormats(BarcodeFormat::QRCode).setTryHarder(true).setTryRotate(false);
  SetupCode parsed;
  for (const auto &found : ZXing::ReadBarcodes({gray, width, height, ZXing::ImageFormat::Lum, rowBytes}, options)) {
    if (const std::string text = found.text(); parseSetupCode(text, parsed)) return text;
  }
  return "";
}

}  // namespace decode
#endif
