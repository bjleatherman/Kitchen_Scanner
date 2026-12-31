#ifdef CAMERA_READER
#include "decode.h"

#include <ReadBarcode.h>

#include <algorithm>
#include <cmath>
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
void blackAndWhite(const int *line, int length, int step, uint8_t *out) {
  const int margin = 2 * 2 * step;  // so that a plain area comes out white, not speckled
  int sum = 0, count = 0;
  for (int i = 0; i < NEAR; i++, count++) sum += line[i];
  for (int i = 0; i < length; i++) {
    if (i + NEAR < length) sum += line[i + NEAR], count++;
    if (i > NEAR) sum -= line[i - NEAR - 1], count--;
    const int sharp = 3 * line[i] - line[std::max(0, i - 2)] - line[std::min(length - 1, i + 2)];
    out[i] = (sharp + margin) * count < sum ? 0 : 255;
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
  return stripesIn(sumStrips(gray, width, height, sideways));
}

Read stripesIn(const blurry::Strips &strips, bool (*outOfTime)()) {
  // Lines run across the bars, so averaging pixels from one line to the next follows the bars and
  // removes grain without blurring them.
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
    blackAndWhite(sharp.data(), length, strips.step, &image[2 * i * length]);
    blackAndWhite(soft.data(), length, strips.step, &image[(2 * i + 1) * length]);
  }
  static const auto options = common()
                                  .setFormats(BarcodeFormat::UPCA | BarcodeFormat::UPCE | BarcodeFormat::EAN13 |
                                              BarcodeFormat::EAN8)
                                  .setTryHarder(true)
                                  .setTryRotate(false)
                                  .setMinLineCount(3)
                                  .setMaxNumberOfSymbols(1);
  for (const auto &found : ZXing::ReadBarcodes({image.data(), length, 2 * lines, ZXing::ImageFormat::Lum}, options)) {
    const std::string gtin = parseBarcode(found.text());
    if (gtin.empty()) continue;
    if (!(found.format() & (BarcodeFormat::UPCA | BarcodeFormat::EAN13))) return {gtin, false};
    const auto at = found.position();
    const auto opinion = blurry::check(strips, std::stoull(gtin), at.topLeft().x, at.topRight().x,
                                       std::min(at.topLeft().y, at.bottomLeft().y) / 2,
                                       std::max(at.topLeft().y, at.bottomLeft().y) / 2, outOfTime);
    if (opinion != blurry::Opinion::Disagree) return {gtin, opinion == blurry::Opinion::Agree};
  }
  return {};
}

Read stripesInBlur(const uint8_t *gray, int width, int height, bool sideways, bool (*outOfTime)()) {
  return stripesInBlur(sumStrips(gray, width, height, sideways), outOfTime);
}

Read stripesInBlur(const blurry::Strips &strips, bool (*outOfTime)()) {
  bool sure = false;
  const std::string digits = blurry::upc(strips, sure, outOfTime);
  return {digits.empty() ? "" : "0" + digits, sure};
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

Read squares(const uint8_t *gray, int width, int height, int rowBytes, bool dataMatrix) {
  static const auto all = common()
                              .setFormats(BarcodeFormat::QRCode | BarcodeFormat::DataMatrix)
                              .setTryHarder(true)
                              .setTryRotate(true)  // only DataMatrix needs this
                              .setMaxNumberOfSymbols(4);
  static const auto onlyQr = ZXing::ReaderOptions(all).setFormats(BarcodeFormat::QRCode).setTryRotate(false);
  return firstProduct({gray, width, height, ZXing::ImageFormat::Lum, rowBytes}, dataMatrix ? all : onlyQr, true);
}

Read squareIn(const uint8_t *gray, const uint8_t *half, int width, int height, const find_codes::Box &box, bool dataMatrix) {
  constexpr int ROOM = 40;  // the box can be a tile short on each side
  constexpr int MOST_WIDE = 800, MOST_HIGH = 640;  // more takes too long, and too much memory
  int left = std::max(0, box.left - ROOM), right = std::min(width, box.left + box.width + ROOM);
  int top = std::max(0, box.top - ROOM), bottom = std::min(height, box.top + box.height + ROOM);
  if (std::max(box.width, box.height) > 400) {
    const uint8_t *from = half + top / 2 * (width / 2) + left / 2;
    if (Read read = squares(from, (right - left) / 2, (bottom - top) / 2, width / 2, dataMatrix); !read.gtin.empty()) return read;
  }
  if (right - left > MOST_WIDE) left = (left + right - MOST_WIDE) / 2, right = left + MOST_WIDE;
  if (bottom - top > MOST_HIGH) top = (top + bottom - MOST_HIGH) / 2, bottom = top + MOST_HIGH;
  const int w = right - left, h = bottom - top;
  return squares(gray + top * width + left, w, h, width, dataMatrix);
}

std::string setupCode(const uint8_t *gray, int width, int height, int rowBytes) {
  static const auto options = common().setFormats(BarcodeFormat::QRCode).setTryHarder(true).setTryRotate(false);
  SetupCode parsed;
  for (const auto &found : ZXing::ReadBarcodes({gray, width, height, ZXing::ImageFormat::Lum, rowBytes}, options)) {
    if (const std::string text = found.text(); parseSetupCode(text, parsed)) return text;
  }
  return "";
}

Read search(const uint8_t *gray, const uint8_t *half, int width, int height, unsigned turn, bool (*outOfTime)()) {
  auto found = find_codes::find(half, width / 2, height / 2, 2);
  // Grain hides a dark or blurry barcode, so look again at a quarter of the size, where it's averaged away.
  const int w = width / 4, h = height / 4;
  std::vector<uint8_t> quarter(w * h);
  for (int y = 0; y < h; y++) {
    const uint8_t *a = half + 2 * y * (width / 2), *b = a + width / 2;
    for (int x = 0; x < w; x++) quarter[y * w + x] = (a[2 * x] + a[2 * x + 1] + b[2 * x] + b[2 * x + 1]) / 4;
  }
  for (const auto &place : find_codes::find(quarter.data(), w, h, 4).bars) {
    const bool known = std::any_of(found.bars.begin(), found.bars.end(), [&](const auto &p) {
      return std::hypot(p.x - place.x, p.y - place.y) < 60 && std::fabs(std::sin(p.angle - place.angle)) < .2f &&
             std::fabs(p.across / place.across - 1) < .3f;
    });
    if (!known) found.bars.push_back(place);
  }
  std::vector<blurry::Strips> likely, others;
  for (const auto &place : found.bars) {
    if (outOfTime && outOfTime()) break;
    const int bars = find_codes::countBars(gray, width, height, place);
    if (bars < 20) continue;
    // UPC-A and EAN-13 have 59 bars and gaps. Blur hides some, and print beside them adds some.
    auto &group = bars >= 36 && bars <= 80 ? likely : others;
    group.push_back(find_codes::cut(gray, width, height, place));
    if (Read read = stripesIn(group.back(), outOfTime); !read.gtin.empty()) return read;
  }
  const auto late = [&] { return outOfTime && outOfTime(); };
  const auto blurred = [&](const std::vector<blurry::Strips> &group) {
    for (const auto &strips : group) {
      if (late()) break;
      if (Read read = stripesInBlur(strips, outOfTime); !read.gtin.empty()) return read;
    }
    return Read();
  };
  // The likeliest square, then by turns one of the others or a quick look at everything.
  const auto square = [&]() -> Read {
    const auto &boxes = found.squares;
    const bool dataMatrix = (turn + 1) / 2 % 2 == 0;  // these take most of the time, and are rare
    if (!boxes.empty()) {
      if (Read read = squareIn(gray, half, width, height, boxes[0], dataMatrix); !read.gtin.empty()) return read;
    }
    if (late()) return {};
    if (turn / 2 % 2 || boxes.size() < 2) return squares(half, width / 2, height / 2, width / 2, dataMatrix);
    return squareIn(gray, half, width, height, boxes[1 + turn / 4 % (boxes.size() - 1)], dataMatrix);
  };
  // Both are slow, so in a hard picture only the first may get its turn. Bars are far more common.
  const bool squareFirst = turn % 4 == 3 || likely.empty();
  if (Read read = squareFirst ? square() : blurred(likely); !read.gtin.empty()) return read;
  if (late()) return {};
  if (Read read = squareFirst ? blurred(likely) : square(); !read.gtin.empty()) return read;
  return blurred(others);
}

}  // namespace decode
#endif
