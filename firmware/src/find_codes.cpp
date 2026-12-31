#ifdef CAMERA_READER
#pragma GCC optimize("O2")
#include "find_codes.h"

#include <algorithm>
#include <cmath>

namespace find_codes {
namespace {

constexpr int TILE = 16;  // pixels of the small picture
constexpr size_t MOST = 12;

// How strongly the brightness changes in a tile, and in which direction. The direction is kept
// doubled, so that a change from dark to light and one from light to dark add up.
struct Change {
  float all = 0, x = 0, y = 0;
  void add(const Change &c) { all += c.all, x += c.x, y += c.y; }
  float oneWay() const { return std::sqrt(x * x + y * y); }
};

Change changeIn(const uint8_t *small, int width, int left, int top) {
  int32_t xx = 0, yy = 0, xy = 0;
  for (int y = top; y < top + TILE; y += 2) {
    const uint8_t *row = small + y * width, *above = row - width, *below = row + width;
    for (int x = left; x < left + TILE; x++) {
      const int dx = row[x + 1] - row[x - 1], dy = below[x] - above[x];
      xx += dx * dx;
      yy += dy * dy;
      xy += dx * dy;
    }
  }
  return {float(xx + yy), float(xx - yy), 2.f * xy};
}

}  // namespace

Found find(const uint8_t *small, int width, int height, int scale) {
  const int tile = TILE * scale;  // in pixels of the full picture
  const int cols = (width - 2) / TILE, rows = (height - 2) / TILE;
  std::vector<Change> tiles(cols * rows), smooth(cols * rows);
  for (int r = 0; r < rows; r++) {
    for (int c = 0; c < cols; c++) tiles[r * cols + c] = changeIn(small, width, 1 + c * TILE, 1 + r * TILE);
  }
  for (int r = 0; r < rows; r++) {
    for (int c = 0; c < cols; c++) {
      for (int y = std::max(0, r - 1); y <= std::min(rows - 1, r + 1); y++) {
        for (int x = std::max(0, c - 1); x <= std::min(cols - 1, c + 1); x++) smooth[r * cols + c].add(tiles[y * cols + x]);
      }
    }
  }
  constexpr float FAINTEST = 9 * TILE * TILE / 2 * 12;
  const auto striped = [&](int i) {
    const float oneWay = smooth[i].oneWay();
    return oneWay > FAINTEST && oneWay > .45f * smooth[i].all && tiles[i].oneWay() > .3f * tiles[i].all;
  };

  Found found;
  std::vector<Place> &places = found.bars;
  std::vector<bool> seen(cols * rows);
  std::vector<int> group;
  for (int first = 0; first < cols * rows; first++) {
    if (seen[first] || !striped(first)) continue;
    group.assign(1, first);
    seen[first] = true;
    Change sum;
    for (size_t k = 0; k < group.size(); k++) {
      const int i = group[k], r = i / cols, c = i % cols;
      sum.add(tiles[i]);
      const Change &here = smooth[i];
      for (int y = std::max(0, r - 1); y <= std::min(rows - 1, r + 1); y++) {
        for (int x = std::max(0, c - 1); x <= std::min(cols - 1, c + 1); x++) {
          const int n = y * cols + x;
          if (seen[n] || !striped(n)) continue;
          const float alike = (here.x * smooth[n].x + here.y * smooth[n].y) / (here.oneWay() * smooth[n].oneWay());
          if (alike < .8f) continue;  // turned by more than 18 degrees
          seen[n] = true;
          group.push_back(n);
        }
      }
    }
    if (group.size() < 6) continue;
    const float angle = .5f * std::atan2(sum.y, sum.x), cosine = std::cos(angle), sine = std::sin(angle);
    float fromA = 1e9f, toA = -1e9f, fromB = 1e9f, toB = -1e9f;
    for (int i : group) {
      const float x = (i % cols + .5f) * tile, y = (i / cols + .5f) * tile;
      const float a = x * cosine + y * sine, b = -x * sine + y * cosine;
      fromA = std::min(fromA, a), toA = std::max(toA, a);
      fromB = std::min(fromB, b), toB = std::max(toB, b);
    }
    const float a = (fromA + toA) / 2, b = (fromB + toB) / 2;
    // The white margin on each side is about a tenth of the barcode.
    const float across = (toA - fromA + tile) * 1.2f + 4 * tile, along = toB - fromB + tile;
    places.push_back({a * cosine - b * sine, a * sine + b * cosine, angle, across, along, sum.oneWay()});
  }
  std::sort(places.begin(), places.end(), [](const Place &a, const Place &b) { return a.weight > b.weight; });
  if (places.size() > MOST) places.resize(MOST);

  // A square code is busy both ways, all over, with a plain margin around it.
  const auto busy = [&](int i) { return tiles[i].all > 4 * FAINTEST / 9 && tiles[i].oneWay() < .75f * tiles[i].all; };
  std::fill(seen.begin(), seen.end(), false);
  for (int first = 0; first < cols * rows; first++) {
    if (seen[first] || !busy(first)) continue;
    group.assign(1, first);
    seen[first] = true;
    int left = cols, right = 0, top = rows, bottom = 0;
    float all = 0;
    for (size_t k = 0; k < group.size(); k++) {
      const int i = group[k], r = i / cols, c = i % cols;
      left = std::min(left, c), right = std::max(right, c);
      top = std::min(top, r), bottom = std::max(bottom, r);
      all += tiles[i].all;
      for (const auto &[y, x] : {std::pair{r - 1, c}, {r + 1, c}, {r, c - 1}, {r, c + 1}}) {
        if (y < 0 || y >= rows || x < 0 || x >= cols || seen[y * cols + x] || !busy(y * cols + x)) continue;
        seen[y * cols + x] = true;
        group.push_back(y * cols + x);
      }
    }
    if (group.size() < 3) continue;
    const float w = right - left + 1, h = bottom - top + 1;
    found.squares.push_back({int(left * tile), int(top * tile), int(w * tile), int(h * tile),
                             all / (w * h) * std::min(w, h) / std::max(w, h) * std::sqrt(std::min(w * h, 100.f))});
  }
  std::sort(found.squares.begin(), found.squares.end(), [](const Box &a, const Box &b) { return a.weight > b.weight; });
  if (found.squares.size() > MOST) found.squares.resize(MOST);
  return found;
}

namespace {

blurry::Strips turned(const uint8_t *gray, int width, int height, const Place &place) {
  blurry::Strips strips;
  const int step = strips.step = place.along < 150 ? 4 : blurry::Strips::STEP;
  strips.length = int(place.across);
  strips.count = std::max(1, int(place.along) / step);
  strips.sums.resize(strips.count * strips.length);
  // Positions are in 1/65536 of a pixel.
  const float cosine = std::cos(place.angle), sine = std::sin(place.angle);
  const int32_t stepX = std::lround(cosine * 65536), stepY = std::lround(sine * 65536);
  for (int line = 0; line < strips.count * step; line++) {
    uint16_t *to = &strips.sums[line / step * strips.length];
    const float b = line - strips.count * step / 2.f, a = -strips.length / 2.f;
    int32_t x = std::lround((place.x + a * cosine - b * sine) * 65536);
    int32_t y = std::lround((place.y + a * sine + b * cosine) * 65536);
    for (int i = 0; i < strips.length; i++, x += stepX, y += stepY) {
      const int px = std::clamp<int>(x >> 16, 0, width - 2), py = std::clamp<int>(y >> 16, 0, height - 2);
      const uint8_t *p = gray + py * width + px;
      const int fx = (x >> 8) & 255, fy = (y >> 8) & 255;
      const int top = p[0] * 256 + (p[1] - p[0]) * fx, bottom = p[width] * 256 + (p[width + 1] - p[width]) * fx;
      to[i] += (top * 256 + (bottom - top) * fy) >> 16;
    }
  }
  return strips;
}

// How crisp the bars are when lines are averaged along a slant of `slope`.
float crispness(const blurry::Strips &strips, float slope) {
  const int group = 48 / strips.step;
  constexpr int SPAN = 2;
  float total = 0;
  for (int first = 0; first + group <= strips.count; first += group) {
    const uint16_t *lines[12];
    int from = 0, to = strips.length - SPAN;
    for (int k = 0; k < group; k++) {
      const int shift = std::lround(slope * strips.step * (k - (group - 1) / 2.f));
      lines[k] = strips.line(first + k) + shift;
      from = std::max(from, -shift);
      to = std::min(to, strips.length - SPAN - shift);
    }
    uint32_t sum = 0;
    for (int x = from; x < to; x += 2) {
      int change = 0;
      for (int k = 0; k < group; k++) change += lines[k][x + SPAN] - lines[k][x];
      change /= 16;  // so that the sum of a thousand squares fits
      sum += change * change;
    }
    total += sum;
  }
  return total;
}

}  // namespace

int countBars(const uint8_t *gray, int width, int height, Place place) {
  place.along = 24;
  int most = 0;
  const blurry::Strips strips = turned(gray, width, height, place);
  for (int i = 0; i < strips.count; i++) {
    const uint16_t *line = strips.line(i);
    const auto ends = std::minmax_element(line, line + strips.length);
    const int enough = std::max(3 * strips.step, (*ends.second - *ends.first) / 10);
    int low = line[0], high = low, turns = 0;
    bool up = true;
    for (int x = 0; x < strips.length; x++) {
      low = std::min<int>(low, line[x]);
      high = std::max<int>(high, line[x]);
      if (up ? line[x] < high - enough : line[x] > low + enough) {
        up = !up;
        turns++;
        low = high = line[x];
      }
    }
    most = std::max(most, turns);
  }
  return most;
}

blurry::Strips cut(const uint8_t *gray, int width, int height, Place place) {
  blurry::Strips strips = turned(gray, width, height, place);
  // Fine bars look more upright or level than they are, so the angle needs a second look.
  float best = 0, most = crispness(strips, 0);
  for (float step = .05f; step > .01f; step /= 2) {
    const float middle = best;
    for (int i = step == .05f ? -5 : -1; i <= (step == .05f ? 5 : 1); i++) {
      if (i == 0) continue;
      if (const float crisp = crispness(strips, middle + i * step); crisp > most) most = crisp, best = middle + i * step;
    }
  }
  if (std::fabs(best) < .015f) return strips;
  place.angle -= std::atan(best);
  return turned(gray, width, height, place);
}

}  // namespace find_codes
#endif
