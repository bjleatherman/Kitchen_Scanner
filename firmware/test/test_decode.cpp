// Checks barcode reading on drawn pictures that are tilted, blurred and noisy like the camera's.
// Needs zxing-cpp, which `pio run -e camera` downloads. Run with `make test-decode`.
#include <cmath>
#include <cstdio>
#include <functional>
#include <random>
#include <string>

#include "../src/decode.h"
#include "codes.h"

static int checks = 0, failures = 0;

static void check(bool ok, const char *what) {
  checks++;
  if (!ok) {
    failures++;
    std::printf("FAILED: %s\n", what);
  }
}

struct Picture {
  int width, height;
  std::vector<uint8_t> pixels;
};

// `dark(x, y)` gives the code in modules, with 0,0 in its top left corner.
static Picture draw(int width, int height, double cols, double rows, std::function<bool(double, double)> dark,
                    double pixelsPerModule, double degrees, double blurModules, double noise, double light = 1) {
  constexpr double QUIET = 9;
  const double a = degrees * M_PI / 180, c = std::cos(a), s = std::sin(a);
  std::vector<float> image(width * height);
  for (int y = 0; y < height; y++) {
    for (int x = 0; x < width; x++) {
      double sum = 0;
      for (const double sy : {-.25, .25}) {
        for (const double sx : {-.25, .25}) {
          const double dx = (x + sx - width / 2) / pixelsPerModule, dy = (y + sy - height / 2) / pixelsPerModule;
          const double u = dx * c + dy * s + cols / 2, v = -dx * s + dy * c + rows / 2;
          const bool label = u > -QUIET && u < cols + QUIET && v > -QUIET && v < rows + QUIET;
          const bool ink = u >= 0 && u < cols && v >= 0 && v < rows && dark(u, v);
          sum += ink ? 45 : label ? 190 : 110;
        }
      }
      image[y * width + x] = sum / 4 * light;
    }
  }
  const double sigma = blurModules * pixelsPerModule;
  const int r = std::ceil(sigma * 3);
  std::vector<float> weights;
  float total = 0;
  for (int i = -r; i <= r; i++) weights.push_back(sigma > 0 ? std::exp(-i * i / (2 * sigma * sigma)) : 1);
  for (float w : weights) total += w;
  for (const bool across : {true, false}) {
    std::vector<float> from = image;
    for (int y = 0; y < height; y++) {
      for (int x = 0; x < width; x++) {
        float sum = 0;
        for (int i = -r; i <= r; i++) {
          const int px = across ? std::min(std::max(x + i, 0), width - 1) : x;
          const int py = across ? y : std::min(std::max(y + i, 0), height - 1);
          sum += weights[i + r] * from[py * width + px];
        }
        image[y * width + x] = sum / total;
      }
    }
  }
  static std::mt19937 random(1);
  std::normal_distribution<float> grain(0, noise);
  Picture p{width, height, std::vector<uint8_t>(width * height)};
  for (size_t i = 0; i < image.size(); i++) p.pixels[i] = std::min(255.f, std::max(0.f, image[i] + grain(random)));
  return p;
}

static std::string upcBars(const std::string &digits) {
  static const char *L[] = {"0001101", "0011001", "0010011", "0111101", "0100011",
                            "0110001", "0101111", "0111011", "0110111", "0001011"};
  std::string bars = "101";
  for (int i = 0; i < 12; i++) {
    if (i == 6) bars += "01010";
    for (const char *b = L[digits[i] - '0']; *b; b++) bars += i < 6 ? *b : *b == '0' ? '1' : '0';
  }
  return bars + "101";
}

static std::string eanBars(const std::string &digits) {
  static const int SECOND[] = {0, 11, 13, 14, 19, 25, 28, 21, 22, 26};  // which left digits use the second style
  std::string bars = upcBars(digits.substr(1));
  for (int i = 0; i < 6; i++) {
    if (!(SECOND[digits[0] - '0'] >> (5 - i) & 1)) continue;
    std::string digit = bars.substr(3 + 7 * i, 7);
    for (char &c : digit) c = c == '0' ? '1' : '0';
    bars.replace(3 + 7 * i, 7, std::string(digit.rbegin(), digit.rend()));
  }
  return bars;
}

static Picture upc(const std::string &digits, double ppm, double degrees, double blur) {
  const std::string bars = upcBars(digits);
  return draw(800, 600, 95, 70, [&](double x, double) { return bars[int(x)] == '1'; }, ppm, degrees, blur, 5);
}

static Picture square(const std::vector<std::string> &code, double ppm, double degrees, double blur) {
  return draw(800, 600, code[0].size(), code.size(), [&](double x, double y) { return code[int(y)][int(x)] == '#'; },
              ppm, degrees, blur, 5);
}

static decode::Read stripes(const Picture &p) { return decode::stripes(p.pixels.data(), p.width, p.height); }
static decode::Read squares(const Picture &p) {
  return decode::squares(p.pixels.data(), p.width, p.height, p.width);
}

// Like a label with a bright room behind it: a quarter of the usual light, and plenty of grain.
static Picture darkUpc(const std::string &digits, double degrees) {
  const std::string bars = upcBars(digits);
  return draw(800, 600, 95, 70, [&](double x, double) { return bars[int(x)] == '1'; }, 4, degrees, .3, 7, .25);
}

int main(int argc, char **) {
  const std::string gtin = "0012345678905";
  for (const double degrees : {0., 4., -8., 90., 180.}) {
    const auto read = stripes(upc("012345678905", 3, degrees, .25));
    check(read.gtin == gtin && !read.sure, "UPC-A");
  }
  for (const double degrees : {0., 20., 45., 180.}) {
    const auto read = squares(square(GS1_QR, 4, degrees, .25));
    check(read.gtin == gtin && read.sure, "GS1 QR");
    check(squares(square(GS1_DATAMATRIX, 5, degrees, .25)).gtin == gtin, "GS1 DataMatrix");
  }
  check(squares(square(AD_QR, 5, 0, .2)).gtin.empty(), "a QR code with no product number is skipped");
  check(stripes(upc("012345678904", 3, 0, .2)).gtin.empty(), "a wrong check digit is refused");

  for (const double degrees : {0., 4., 90., 94., 180.}) {
    const Picture p = darkUpc("012345678905", degrees);
    check(stripes(p).gtin.empty(), "a dark, grainy UPC-A needs the grain removed");
    const bool sideways = degrees == 90 || degrees == 94;
    check(decode::stripesInGrain(p.pixels.data(), p.width, p.height, sideways).gtin == gtin, "dark, grainy UPC-A");
  }

  // Out of focus: the bars run together, so only matching whole codes can read them.
  const auto blurry = [](const std::string &bars, double degrees, double blur, bool sideways) {
    const Picture p = draw(800, 600, 95, 70, [&](double x, double) { return bars[int(x)] == '1'; }, 6, degrees, blur, 7, .5);
    return decode::stripesInBlur(p.pixels.data(), p.width, p.height, sideways).gtin;
  };
  const std::string code = upcBars("769344000786");
  for (const double degrees : {0., 3., 180.}) check(blurry(code, degrees, .85, false) == "0769344000786", "blurry UPC-A");
  check(blurry(code, 90, .85, true) == "0769344000786", "blurry UPC-A, sideways");
  check(blurry(code, 0, 1.6, false).empty(), "far too blurry");
  std::string other = code;
  other.replace(10, 7, "0100111");  // a digit in EAN-13's second style
  check(blurry(other, 0, .85, false).empty(), "another kind of barcode is not taken for a UPC-A");
  std::string covered = code;
  covered.replace(20, 12, "000000000000");
  check(blurry(covered, 0, .85, false).empty(), "bars hidden by a finger");
  check(blurry(std::string(95, '0'), 0, .85, false).empty(), "no barcode");

  for (const double degrees : {0., 20., 180.}) {
    const Picture p = square(SETUP_QR, 6, degrees, .3);
    check(decode::setupCode(p.pixels.data(), p.width, p.height, p.width) == "KS1:ABCD-EFGH:My%20Home:pass%3Aword1", "setup QR");
    check(squares(p).gtin.empty(), "a setup QR is not a product");
  }
  const Picture product = square(GS1_QR, 6, 0, .3);
  check(decode::setupCode(product.pixels.data(), product.width, product.height, product.width).empty(), "a product QR is not for setup");

  // A whole picture: the code is found wherever it is and however it is turned.
  const auto search = [](const Picture &p) {
    std::vector<uint8_t> half(p.width / 2 * (p.height / 2));
    for (int y = 0; y < p.height / 2; y++) {
      for (int x = 0; x < p.width / 2; x++) {
        const uint8_t *a = &p.pixels[2 * y * p.width + 2 * x], *b = a + p.width;
        half[y * (p.width / 2) + x] = (a[0] + a[1] + b[0] + b[1]) / 4;
      }
    }
    return decode::search(p.pixels.data(), half.data(), p.width, p.height, 0);
  };
  const auto striped = [&](const std::string &bars, double ppm, double degrees, double blur) {
    return search(draw(1600, 1200, 95, 70, [&](double x, double) { return bars[int(x)] == '1'; }, ppm, degrees, blur, 5));
  };
  for (const double degrees : {0., 33., 77., 90., 141., 200., 290.}) {
    const auto read = striped(code, 3, degrees, .3);
    check(read.gtin == "0769344000786" && read.sure, "UPC-A at any angle, sure from one picture");
  }
  check(striped(code, 1.6, 50, .2).gtin == "0769344000786", "a small UPC-A");
  check(striped(code, 6, 130, .8).gtin == "0769344000786", "a blurry UPC-A at an angle");
  const auto ean = striped(eanBars("4006381333931"), 3, 25, .3);
  check(ean.gtin == "4006381333931" && ean.sure, "EAN-13 at an angle, sure from one picture");
  check(striped(covered, 4, 20, .3).gtin.empty(), "bars hidden by a finger, whole picture");
  check(search(square(GS1_QR, 4, 30, .25)).gtin == gtin, "GS1 QR in a whole picture");
  check(search(square(GS1_DATAMATRIX, 5, 60, .25)).gtin == gtin, "GS1 DataMatrix in a whole picture");
  {  // The bars say one thing and the other reader another.
    const Picture p = draw(1600, 1200, 95, 70, [&](double x, double) { return code[int(x)] == '1'; }, 4, 0, .3, 5);
    const auto strips = find_codes::cut(p.pixels.data(), p.width, p.height, {800, 600, 0, 560, 240, 0});
    const float from = 280 - 47.5f * 4, to = 280 + 47.5f * 4;
    check(blurry::check(strips, 769344000786, from, to, 5, strips.count - 5) == blurry::Opinion::Agree, "a second opinion agrees");
    check(blurry::check(strips, 769844000781, from, to, 5, strips.count - 5) == blurry::Opinion::Disagree, "a second opinion disagrees");
  }

  if (argc > 1) {  // any argument: how much blur is too much, and how often a read is wrong
    std::mt19937 random(2);
    for (const double ppm : {1.5, 2., 3., 4.}) {
      for (const double blur : {.2, .3, .4, .5, .6}) {
        int right = 0, wrong = 0, qr = 0;
        const int tries = 12;
        for (int i = 0; i < tries; i++) {
          std::string digits;
          int sum = 0;
          for (int d = 0; d < 11; d++) {
            digits += char('0' + random() % 10);
            sum += (digits.back() - '0') * (d % 2 ? 1 : 3);
          }
          digits += char('0' + (10 - sum % 10) % 10);
          const auto read = stripes(upc(digits, ppm, int(random() % 17) - 8, blur));
          right += read.gtin == "0" + digits;
          wrong += !read.gtin.empty() && read.gtin != "0" + digits;
          qr += squares(square(GS1_QR, ppm, random() % 360, blur)).gtin == gtin;
        }
        std::printf("%.1f px, blur %.1f: UPC %d right, %d wrong; QR %d right, of %d\n", ppm, blur, right, wrong, qr, tries);
      }
    }
  }
  std::printf("%d checks, %d failed\n", checks, failures);
  return failures ? 1 : 0;
}
