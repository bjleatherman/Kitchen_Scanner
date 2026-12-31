#ifdef CAMERA_READER
#pragma GCC optimize("O2")
#include "blurry.h"

#include <algorithm>
#include <cmath>
#include <utility>

namespace blurry {
std::vector<Fit> lastFits;
namespace {

constexpr int MODULES = 95, PER_MODULE = 2, EDGE = 5;  // EDGE: modules of white looked at each side
constexpr int N = (MODULES + 2 * EDGE) * PER_MODULE;   // samples along the barcode
constexpr int REACH = 5;                               // modules that blur can spread over
constexpr int BAND = 5;                                // strips averaged for one try

constexpr float MOST_ERROR = .10f;  // the share of the picture that a good match may leave unexplained
// Two different codes differ by more than this, because at least two of their digits do.
constexpr float CERTAIN = .02f;

// A digit's seven modules on the left half, first module in the top bit. The right half is inverted.
constexpr uint8_t LEFT[10] = {0x0D, 0x19, 0x13, 0x3D, 0x23, 0x31, 0x2F, 0x3B, 0x37, 0x0B};
constexpr int digitAt(int i) { return i < 6 ? 3 + 7 * i : 50 + 7 * (i - 6); }
constexpr int weightOf(int i) { return i % 2 ? 1 : 3; }

float timeOf(int j) { return (j + .5f) / PER_MODULE - EDGE; }  // where sample j is, in modules

// How much one dark module darkens each sample around it.
struct Kernel {
  float of[2 * REACH * PER_MODULE];  // from REACH modules before the module's left edge
  explicit Kernel(float blur) {
    const auto below = [&](float t) { return .5f * (1 + std::erf(t / (blur * 1.41421356f))); };
    for (int i = 0; i < 2 * REACH * PER_MODULE; i++) {
      const float t = (i + .5f) / PER_MODULE - REACH;
      of[i] = below(t) - below(t - 1);
    }
  }
  float at(int sample, int module) const {
    const int i = sample - (module + EDGE - REACH) * PER_MODULE;
    return i >= 0 && i < 2 * REACH * PER_MODULE ? of[i] : 0;
  }
};

void barsOf(uint64_t code, bool *bars) {
  std::fill(bars, bars + MODULES, false);
  for (int i : {0, 2, 46, 48, 92, 94}) bars[i] = true;
  for (int i = 11; i >= 0; i--, code /= 10) {
    const int pattern = i < 6 ? LEFT[code % 10] : ~LEFT[code % 10];
    for (int k = 0; k < 7; k++) bars[digitAt(i) + k] = pattern >> (6 - k) & 1;
  }
}

// An EAN-13 draws some digits of its left half in a second style, which stand for the first digit.
void barsOfEan(uint64_t code, bool *bars) {
  constexpr uint8_t SECOND[10] = {0b000000, 0b001011, 0b001101, 0b001110, 0b010011, 0b011001, 0b011100, 0b010101, 0b010110, 0b011010};
  barsOf(code % 1000000000000, bars);
  const int second = SECOND[code / 1000000000000];
  for (int i = 0; i < 6; i++) {
    if (!(second >> (5 - i) & 1)) continue;
    bool *digit = bars + digitAt(i);
    std::reverse(digit, digit + 7);
    for (int k = 0; k < 7; k++) digit[k] = !digit[k];
  }
}

void blurred(const bool *bars, const Kernel &kernel, float *out) {
  std::fill(out, out + N, 0.f);
  for (int m = 0; m < MODULES; m++) {
    if (!bars[m]) continue;
    const int first = (m + EDGE - REACH) * PER_MODULE;
    for (int i = std::max(0, -first); i < 2 * REACH * PER_MODULE && first + i < N; i++) out[first + i] += kernel.of[i];
  }
}

// A tilted package stretches one end of the barcode (`curve`), and a round one its middle (`bend`).
float roundness(float u) { return 2.6f * (2 * u - 1); }

// Reads the line at each sample. `slope` is how fast it changes there, per pixel.
void take(const std::vector<float> &line, const Fit &f, float *z, float *slope) {
  const int last = int(line.size()) - 2;
  for (int j = 0; j < N; j++) {
    const float t = timeOf(j), u = t / MODULES;
    const float x = std::clamp(f.start + t * f.module + (f.curve + f.bend * roundness(u)) * 4 * u * (1 - u), 0.f, float(last));
    const int i = std::min(int(x), last);
    slope[j] = line[i + 1] - line[i];
    z[j] = line[i] + (x - i) * slope[j];
  }
}

// Solves a small set of equations in place. Returns false if they have no clear answer.
template <int K>
bool solve(float (&a)[K][K + 1]) {
  for (int c = 0; c < K; c++) {
    int p = c;
    for (int r = c + 1; r < K; r++) {
      if (std::fabs(a[r][c]) > std::fabs(a[p][c])) p = r;
    }
    if (std::fabs(a[p][c]) < 1e-9f) return false;
    if (p != c) std::swap(a[p], a[c]);
    for (int r = 0; r < K; r++) {
      if (r == c) continue;
      const float k = a[r][c] / a[c][c];
      for (int i = c; i <= K; i++) a[r][i] -= k * a[c][i];
    }
  }
  for (int c = 0; c < K; c++) a[c][K] /= a[c][c];
  return true;
}

// The light on the paper, and how much darker the ink is, along the barcode. Both may curve.
struct Shade {
  float white[N], ink[N];
};

struct Try {
  float z[N], slope[N], bars[N], less[N], shade[6], error;
};

// Finds the shading that makes `f` fit best, and how much it leaves unexplained.
void measure(const std::vector<float> &line, const bool *bars, const Fit &f, Try &t) {
  take(line, f, t.z, t.slope);
  blurred(bars, Kernel(f.blur), t.bars);
  float a[6][7] = {}, mean = 0;
  for (int j = 0; j < N; j++) mean += t.z[j] / N;
  float spread = 1e-6f;
  for (int j = 0; j < N; j++) {
    const float u = timeOf(j) / MODULES, z = t.z[j] - mean, b = t.bars[j];
    const float row[6] = {1, u, u * u, b, b * u, b * u * u};
    for (int r = 0; r < 6; r++) {
      for (int c = r; c < 6; c++) a[r][c] += row[r] * row[c];
      a[r][6] += row[r] * z;
    }
    spread += z * z;
  }
  for (int r = 0; r < 6; r++) {
    for (int c = 0; c < r; c++) a[r][c] = a[c][r];
  }
  t.error = 9;
  if (!solve(a)) return;
  for (int r = 0; r < 6; r++) t.shade[r] = a[r][6];
  t.shade[0] += mean;
  float left = 0;
  for (int j = 0; j < N; j++) {
    const float u = timeOf(j) / MODULES;
    const float e = t.z[j] - (t.shade[0] + u * (t.shade[1] + u * t.shade[2])) -
                    t.bars[j] * (t.shade[3] + u * (t.shade[4] + u * t.shade[5]));
    left += e * e;
  }
  t.error = left / spread;
}

// Nudges the position, size, curve and blur until the code fits as well as it can.
void improve(const std::vector<float> &line, const bool *bars, Fit &f, Shade *shade) {
  static Try t, next;
  measure(line, bars, f, t);
  for (int round = 0; round < 8; round++) {
    blurred(bars, Kernel(f.blur + .02f), t.less);
    float a[11][12] = {};
    for (int j = 0; j < N; j++) {
      const float u = timeOf(j) / MODULES, b = t.bars[j], s = t.slope[j];
      const float ink = t.shade[3] + u * (t.shade[4] + u * t.shade[5]);
      const float row[11] = {1, u, u * u, b, b * u, b * u * u,
                             -s, -s * u * MODULES * .1f, -s * 4 * u * (1 - u), -s * 4 * u * (1 - u) * roundness(u),
                             ink * (t.less[j] - b) * 50};
      for (int r = 0; r < 11; r++) {
        for (int c = r; c < 11; c++) a[r][c] += row[r] * row[c];
        a[r][11] += row[r] * t.z[j];
      }
    }
    for (int r = 0; r < 11; r++) {
      for (int c = 0; c < r; c++) a[r][c] = a[c][r];
      if (r >= 6) a[r][r] *= 1.02f;
      // Until the rest is about right, the roundness only leads astray.
      if (r == 9 && t.error > .3f) a[r][r] = 1e9f;
    }
    if (!solve(a)) break;
    bool better = false;
    for (float step = 1; step > .2f; step /= 2) {
      const auto limited = [&](float v, float most) { return std::clamp(v * step, -most, most); };
      Fit g = f;
      g.start += limited(a[6][11], f.module);
      g.module += limited(a[7][11] * .1f, f.module * .02f);
      g.curve = std::clamp(g.curve + limited(a[8][11], f.module), -4 * f.module, 4 * f.module);
      g.bend = std::clamp(g.bend + limited(a[9][11], f.module), -3 * f.module, 3 * f.module);
      g.blur = std::clamp(g.blur + limited(a[10][11], .2f), .3f, 1.5f);
      measure(line, bars, g, next);
      if (next.error < t.error) {
        better = next.error < t.error * .995f;
        f = g;
        std::swap(t, next);
        break;
      }
    }
    if (!better) break;
  }
  f.error = t.error;
  if (!shade) return;
  for (int j = 0; j < N; j++) {
    const float u = timeOf(j) / MODULES;
    shade->white[j] = t.shade[0] + u * (t.shade[1] + u * t.shade[2]);
    shade->ink[j] = -(t.shade[3] + u * (t.shade[4] + u * t.shade[5]));
  }
}

void improve(const std::vector<float> &line, uint64_t code, Fit &f, Shade *shade) {
  bool bars[MODULES];
  barsOf(code, bars);
  improve(line, bars, f, shade);
  f.code = code;
}

// Other kinds of barcode, such as the European EAN-13, draw some digits in a second style. If the
// picture looks more like that anywhere, this isn't a UPC-A and its digits would come out wrong.
// Returns how much of what the code leaves unexplained the best such digit would explain, and puts
// those leftovers in `left`, scaled so that their squares add up to one.
float otherKind(const std::vector<float> &line, const Fit &f, float *left) {
  bool bars[MODULES];
  barsOf(f.code, bars);
  static Try t;
  measure(line, bars, f, t);
  float ink[N];
  for (int j = 0; j < N; j++) {
    const float u = timeOf(j) / MODULES;
    ink[j] = t.shade[3] + u * (t.shade[4] + u * t.shade[5]);
    left[j] = t.z[j] - (t.shade[0] + u * (t.shade[1] + u * t.shade[2])) - t.bars[j] * ink[j];
  }
  float all = 1e-6f, most = 0;
  for (int j = 0; j < N; j++) all += left[j] * left[j];
  const Kernel kernel(f.blur);
  for (int i = 0; i < 12; i++) {
    const int at = digitAt(i), from = (at + EDGE - 3) * PER_MODULE, to = from + 13 * PER_MODULE;
    for (int d = 0; d < 10; d++) {
      float change = 0;  // in what is left unexplained
      for (int j = from; j < to; j++) {
        float more = 0;
        for (int k = 0; k < 7; k++) {
          // The second style is the first one inverted and back to front.
          const bool other = (LEFT[d] >> k & 1) == (i < 6 ? 0 : 1);
          if (other != bars[at + k]) more += other ? kernel.at(j, at + k) : -kernel.at(j, at + k);
        }
        more *= ink[j];
        change += more * more - 2 * more * left[j];
      }
      most = std::max(most, -change);
    }
  }
  for (int j = 0; j < N; j++) left[j] /= std::sqrt(all);
  return most / all;
}

struct Path {
  float cost = 1e30f;
  uint64_t code = 0;
};
struct Best {
  Path first, second;
  void offer(const Path &p) {
    if (p.cost < first.cost) {
      second = first;
      first = p;
    } else if (p.cost < second.cost) {
      second = p;
    }
  }
};

bool checks(uint64_t code) {
  int sum = 0;
  for (int i = 11; i >= 0; i--, code /= 10) sum += weightOf(i) * (code % 10);
  return sum % 10 == 0;
}

// Finds the two codes that best explain the samples. Blur mixes each digit with its neighbours, so
// digits are chosen in runs of three rather than one by one. With `checked`, only codes with a
// correct check digit count, which takes ten times as long.
Best search(const float *z, const Shade &shade, float blur, bool checked) {
  const int sums = checked ? 10 : 1;
  const Kernel kernel(blur);
  constexpr int SAMPLES = 7 * PER_MODULE;
  // What each digit does to the samples over it, and over the digits after and before it.
  static float over[2][3][10][SAMPLES];
  for (int right = 0; right < 2; right++) {
    for (int where = 0; where < 3; where++) {
      for (int d = 0; d < 10; d++) {
        for (int s = 0; s < SAMPLES; s++) {
          float sum = 0;
          for (int k = 0; k < 7; k++) {
            if ((LEFT[d] >> (6 - k) & 1) != right) sum += kernel.at(EDGE * PER_MODULE + s, k + 7 * (where - 1));
          }
          over[right][where][d][s] = sum;
        }
      }
    }
  }
  // [digit before][digit][check sum so far]. The small ones fit in the board's fast memory.
  static std::vector<Best> tables[2][2];
  std::vector<Best> &now = tables[checked][0], &later = tables[checked][1];
  now.assign(100 * sums, {});
  now[0].first = {0, 0};
  for (int i = 0; i < 12; i++) {
    const int at = digitAt(i), first = (at + EDGE) * PER_MODULE;
    const bool hasBefore = i != 0 && i != 6, hasAfter = i != 5 && i != 11;
    float before[10][SAMPLES], here[10][SAMPLES], after[10][SAMPLES], want[SAMPLES], ink[SAMPLES];
    for (int s = 0; s < SAMPLES; s++) {
      const int j = first + s;
      float guards = 0;
      for (int m : {0, 2, 46, 48, 92, 94}) guards += kernel.at(j, m);
      ink[s] = shade.ink[j];
      want[s] = shade.white[j] - z[j] - ink[s] * guards;
      for (int d = 0; d < 10; d++) {
        before[d][s] = over[i / 6][0][d][s] * ink[s];
        here[d][s] = over[i / 6][1][d][s] * ink[s];
        after[d][s] = over[i / 6][2][d][s] * ink[s];
      }
    }
    // How far each choice is from the picture, squared, built up from products of two parts.
    const auto product = [](const float *a, const float *b) {
      float sum = 0;
      for (int s = 0; s < SAMPLES; s++) sum += a[s] * b[s];
      return sum;
    };
    const float base = product(want, want);
    float oneBefore[10] = {}, oneHere[10], oneAfter[10] = {};
    float beforeHere[10][10] = {}, hereAfter[10][10] = {}, beforeAfter[10][10] = {};
    for (int d = 0; d < 10; d++) {
      oneHere[d] = product(here[d], here[d]) - 2 * product(here[d], want);
      if (hasBefore) oneBefore[d] = product(before[d], before[d]) - 2 * product(before[d], want);
      if (hasAfter) oneAfter[d] = product(after[d], after[d]) - 2 * product(after[d], want);
      for (int e = 0; e < 10; e++) {
        if (hasBefore) beforeHere[d][e] = 2 * product(before[d], here[e]);
        if (hasAfter) hereAfter[d][e] = 2 * product(here[d], after[e]);
        if (hasBefore && hasAfter) beforeAfter[d][e] = 2 * product(before[d], after[e]);
      }
    }
    // States are [digit before][digit]. The last digit of each half has nothing after it, so the
    // next half starts from a single state.
    later.assign(100 * sums, {});
    for (int p = 0; p < (hasBefore ? 10 : 1); p++) {
      for (int d = 0; d < 10; d++) {
        const Best *from = &now[hasBefore ? (p * 10 + d) * sums : 0];
        const float known = base + oneBefore[p] + oneHere[d] + beforeHere[p][d];
        for (int n = 0; n < (hasAfter ? 10 : 1); n++) {
          const float cost = std::max(0.f, known + oneAfter[n] + hereAfter[d][n] + beforeAfter[p][n]);
          Best *to = &later[hasAfter ? (d * 10 + n) * sums : 0];
          for (int sum = 0; sum < sums; sum++) {
            if (from[sum].first.cost >= 1e30f) continue;
            Best &next = to[(sum + weightOf(i) * d) % sums];
            next.offer({from[sum].first.cost + cost, from[sum].first.code * 10 + d});
            if (from[sum].second.cost < 1e30f) {
              next.offer({from[sum].second.cost + cost, from[sum].second.code * 10 + d});
            }
          }
        }
      }
    }
    std::swap(now, later);
  }
  return now[0];
}

// The plainest shading: the same paper and ink all along.
void flatShade(const float *z, Shade &shade) {
  float sorted[N];
  std::copy(z, z + N, sorted);
  std::sort(sorted, sorted + N);
  std::fill(shade.white, shade.white + N, sorted[N * 95 / 100]);
  std::fill(shade.ink, shade.ink + N, sorted[N * 95 / 100] - sorted[N * 3 / 100]);
}

// Tries a few positions and curves around a rough guess, without improving any of them, and returns
// the one where some code comes closest. `cost` tells how close, for comparing guesses.
Fit bestStart(const std::vector<float> &line, const Fit &guess, float &cost) {
  float z[N], slope[N];
  static Shade shade;
  Fit best = guess;
  cost = 1e30f;
  for (float curve : {0.f, -1.3f, 1.3f, -2.6f, 2.6f}) {
    for (float shift : {0.f, -.7f, .7f}) {
      Fit f = guess;
      f.curve = curve * guess.module;
      f.start += shift * guess.module;
      take(line, f, z, slope);
      flatShade(z, shade);
      if (shade.ink[0] < 1) continue;
      const float here = search(z, shade, f.blur, false).first.cost / (shade.ink[0] * shade.ink[0]);
      if (here < cost) cost = here, best = f;
    }
  }
  return best;
}

// Works out the code from a rough idea of where the barcode is. Unless `hopeful`, it stops early when
// nothing comes close.
Fit read(const std::vector<float> &line, Fit guess, bool hopeful) {
  float z[N], slope[N];
  take(line, guess, z, slope);
  static Shade shade;
  flatShade(z, shade);

  Fit best = guess;
  best.error = 9;
  // First settle on the digits that look best, then on the best ones with a correct check digit.
  std::vector<uint64_t> tried;
  uint64_t runnerUp = 0;
  bool checked = false;
  for (int round = 0; round < 8; round++) {
    take(line, best, z, slope);
    Best found = search(z, shade, best.blur, checked);
    if (!checked && std::find(tried.begin(), tried.end(), found.first.code) != tried.end()) {
      if (!hopeful && (best.error > 1.5f * MOST_ERROR || best.blur > 1.3f)) return best;
      checked = true;
      if (!checks(best.code)) best.error = 9;
      found = search(z, shade, best.blur, true);
    }
    if (checked) {
      runnerUp = found.first.code == best.code ? found.second.code : found.first.code;
      if (best.error < 9 && std::find(tried.begin(), tried.end(), found.first.code) != tried.end()) break;
    }
    tried.push_back(found.first.code);
    Fit f = best;
    static Shade fresh;
    improve(line, found.first.code, f, &fresh);
    if (f.error < best.error) {
      best = f;
      shade = fresh;
    }
  }
  if (!checked) best.error = 9;
  Fit rival = best;
  improve(line, runnerUp, rival, nullptr);
  if (rival.error < best.error) std::swap(rival, best);
  best.rival = rival.error;
  return best;
}

// Averages a band of strips. `lean` is how far the bars move from one strip to the next, in pixels.
std::vector<float> average(const Strips &s, int first, float lean, bool backwards) {
  std::vector<float> out(s.length);
  for (int k = 0; k < BAND; k++) {
    const uint16_t *line = s.line(first + k);
    const float shift = lean * (k - BAND / 2);
    const int whole = std::floor(shift);
    const float part = shift - whole;
    for (int x = 0; x < s.length; x++) {
      const int a = std::clamp(x + whole, 0, s.length - 1), b = std::min(a + 1, s.length - 1);
      out[x] += (line[a] + part * (line[b] - line[a])) / (BAND * s.step);
    }
  }
  if (backwards) std::reverse(out.begin(), out.end());
  return out;
}

struct Spot {
  int band;
  float start, module;
};

// A UPC-A has 59 bars and gaps. Blur hides some, but anything with far fewer is not one.
bool striped(const std::vector<float> &line, int from, int to) {
  const auto ends = std::minmax_element(line.begin() + from, line.begin() + to);
  const float enough = std::max(1.5f, .08f * (*ends.second - *ends.first));
  float low = line[from], high = low;
  int turns = 0;
  bool up = true;
  for (int x = from; x < to; x++) {
    low = std::min(low, line[x]);
    high = std::max(high, line[x]);
    if (up ? line[x] < high - enough : line[x] > low + enough) {
      up = !up;
      turns++;
      low = high = line[x];
    }
  }
  return turns >= 28 && turns <= 66;
}

// The lowest and highest values in any stretch of a line, looked up at once.
struct Extremes {
  std::vector<std::vector<float>> low, high;  // [k][x] covers 2^k values from x
  explicit Extremes(const std::vector<float> &line) : low{line}, high{line} {
    for (size_t half = 1; 2 * half <= line.size(); half *= 2) {
      const std::vector<float> &l = low.back(), &h = high.back();
      std::vector<float> nextLow(line.size() - 2 * half + 1), nextHigh(nextLow.size());
      for (size_t x = 0; x < nextLow.size(); x++) {
        nextLow[x] = std::min(l[x], l[x + half]);
        nextHigh[x] = std::max(h[x], h[x + half]);
      }
      low.push_back(std::move(nextLow));
      high.push_back(std::move(nextHigh));
    }
  }
  std::pair<float, float> around(int x, int reach) const {
    const int from = std::max(0, x - reach), to = std::min(int(low[0].size()), x + reach + 1);
    const int k = 31 - __builtin_clz(to - from), second = to - (1 << k);
    return {std::min(low[k][from], low[k][second]), std::max(high[k][from], high[k][second])};
  }
};

// Finds stretches as busy as a barcode, with paper on both sides. No flat part inside a barcode is
// longer than 4 modules, and the margins are about 9, so the right size shows itself.
void findSpots(const std::vector<float> &full, int band, std::vector<Spot> &spots) {
  // Half the detail is plenty, and faster, unless the barcode is small.
  const int shrink = full.size() > 500 ? 2 : 1, n = full.size() / shrink;
  std::vector<float> line(n);
  for (int i = 0; i < n; i++) line[i] = (full[shrink * i] + full[shrink * i + shrink - 1]) / 2;
  const Extremes extremes(line);
  for (float module = 1.2f; module * MODULES < n * .92f; module *= 1.12f) {  // in pixels of `line`
    // A long reach copes with faint bars, and a short one with narrow margins.
    for (const auto &[reach, rest] : {std::pair{3.5f, 1.f}, std::pair{2.6f, .6f}}) {
      const int r = std::max(2, int(module * reach + .5f));
      for (int from = -1, calm = 0, x = 0; x <= n; x++) {
        bool busy = false;
        if (x < n) {
          const auto [low, high] = extremes.around(x, r);
          // Thin bars can blur into an even gray, but never one as light as the paper nearby.
          busy = high - low > std::max(3.f, .11f * high) ||
                 line[x] < .88f * extremes.around(x, int(module * 12)).second;
        }
        if (busy) {
          if (from < 0) from = x;
          calm = 0;
        } else if (from >= 0 && (++calm > module * rest || x == n)) {
          const int to = x - calm;
          const float size = float(to - from - 2 * r) / MODULES;
          if (size > module * .9f && size < module * 1.12f && striped(line, from + r, to - r)) {
            spots.push_back({band, float(shrink * (from + r)), shrink * size});
          }
          from = -1;
        }
      }
    }
  }
}

bool convincing(const Fit &f) { return f.error < MOST_ERROR && f.rival > f.error * 1.15f && f.blur < 1.15f; }

// Reads the barcode that a group of spots belongs to, as a 12-digit number, or 0.
uint64_t readGroup(const Strips &strips, const std::vector<Spot> &group, bool &sure, bool (*outOfTime)()) {
  // How far the bars lean, and where they are in the middle.
  float mb = 0, ms = 0, mm = 0, sbb = 0, sbs = 0;
  for (const Spot &s : group) mb += s.band, ms += s.start, mm += s.module;
  mb /= group.size(), ms /= group.size(), mm /= group.size();
  for (const Spot &s : group) sbb += (s.band - mb) * (s.band - mb), sbs += (s.band - mb) * (s.start - ms);
  const float lean = std::clamp(sbs / sbb, -1.6f, 1.6f);

  // Three parts of the barcode that share no pixels have to agree, or two with the third unsure.
  const int top = group.front().band, bottom = group.back().band;
  const int middle = (top + bottom) / 2, apart = std::max(BAND, (bottom - top) / 3);
  uint64_t agreed = 0;
  int votes = 0;
  float doubt = 0, worst = 0;
  static float left[3][N];
  bool backwards = false;
  Fit known;
  int knownBand = 0;
  for (int band : {middle, middle - apart, middle + apart}) {
    if (band < 0 || band + BAND > strips.count) continue;
    Fit best;
    float other = 0;
    // Flat first, then round like a can.
    for (float bend : {0.f, 1.2f}) {
      if (bend && (votes || convincing(best))) break;
      std::vector<float> lines[2];
      Fit guesses[2];
      float costs[2] = {};
      for (int way = 0; way < 2; way++) {
        if (votes && bool(way) != backwards) continue;
        if (outOfTime && outOfTime()) return 0;
        lines[way] = average(strips, band, lean, way);
        Fit &guess = guesses[way];
        if (votes) {
          guess = known;
          guess.start += (band - knownBand) * (way ? -lean : lean);
        } else {
          const float start = ms + (band - mb) * lean;
          guess.module = mm;
          guess.bend = bend * mm;
          guess.blur = .8f;
          guess.start = way ? strips.length - 1 - (start + mm * MODULES) : start;
          guess = bestStart(lines[way], guess, costs[way]);
        }
      }
      const int likelier = votes ? backwards : costs[1] < costs[0];
      for (int way : {likelier, 1 - likelier}) {
        if (convincing(best) || lines[way].empty()) continue;
        if (outOfTime && outOfTime()) return 0;
        const Fit f = read(lines[way], guesses[way], votes > 0);
        if (f.error < best.error) {
          best = f;
          other = f.error < MOST_ERROR ? otherKind(lines[way], f, left[votes]) : 0;
          if (!votes) backwards = way;
        }
      }
    }
    lastFits.push_back(best);
    if (!convincing(best)) {
      if (!votes && (band != middle || best.error > .3f)) return 0;
      continue;
    }
    if (votes && best.code != agreed) return 0;
    agreed = best.code;
    known = best;
    knownBand = band;
    doubt += other;
    worst = std::max(worst, best.error);
    votes++;
  }
  if (votes < 2 || doubt / votes > .05f) return 0;
  // What a right answer leaves is mostly grain, which differs from part to part. If the same
  // leftovers show in every part, the bars themselves don't match. Leftovers bunched on one digit
  // mean that something, such as a finger, hides some of its bars.
  float same[N], all = 0;
  for (int j = 0; j < N; j++) {
    same[j] = 0;
    for (int a = 0; a < votes; a++) {
      for (int b = 0; b < a; b++) same[j] += left[a][j] * left[b][j] / (votes * (votes - 1) / 2);
    }
    all += same[j];
  }
  if (all * known.error > .03f) return 0;
  for (int i = 0; i < 12; i++) {
    float here = 0;
    const int from = (digitAt(i) + EDGE - 3) * PER_MODULE;
    for (int j = from; j < from + 13 * PER_MODULE; j++) here += same[j];
    if (here * known.error > .007f) return 0;
  }
  sure = votes == 3 && worst < CERTAIN;
  return agreed;
}

}  // namespace

Opinion check(const Strips &strips, uint64_t code, float from, float to, int top, int bottom, bool (*outOfTime)()) {
  lastFits.clear();
  const bool backwards = to < from;
  const int middle = (top + bottom - BAND) / 2, apart = std::max(BAND, (bottom - top) / 3);
  int agree = 0;
  bool bars[MODULES];
  barsOfEan(code, bars);
  for (int band : {middle, middle - apart, middle + apart}) {
    if (band < 0 || band + BAND > strips.count) continue;
    const std::vector<float> line = average(strips, band, 0, backwards);
    Fit f;
    f.module = std::fabs(to - from) / MODULES;
    f.start = backwards ? strips.length - 1 - from : from;
    f.blur = .6f;
    if (f.module < 1) return Opinion::Unsure;
    Fit fit = f;
    static Try t;
    for (float bend : {.3f, 1.1f, 2.f}) {
      for (float curve : {0.f, -.7f, .7f, -1.4f, 1.4f, -2.2f, 2.2f, -3.f, 3.f}) {
        Fit g = f;
        g.curve = curve * f.module;
        g.bend = bend * f.module;
        measure(line, bars, g, t);
        if (t.error < fit.error) fit = g, fit.error = t.error;
      }
      if (fit.error < .2f) break;
    }
    improve(line, bars, fit, nullptr);
    fit.code = code;
    lastFits.push_back(fit);
    if (fit.error < CERTAIN) {
      if (++agree == 2) return Opinion::Agree;
      continue;
    }
    if (outOfTime && outOfTime()) return Opinion::Unsure;
    float cost;
    const Fit other = read(line, bestStart(line, f, cost), false);
    lastFits.push_back(other);
    if (other.code != code && other.error < .15f && other.rival > 1.15f * other.error && other.error < .7f * fit.error) {
      return Opinion::Disagree;
    }
  }
  return Opinion::Unsure;
}

std::string upc(const Strips &strips, bool &sure, bool (*outOfTime)()) {
  lastFits.clear();
  std::vector<Spot> spots;
  const int stride = std::clamp((strips.count - BAND) / 6, 1, BAND);
  for (int b = 0; b + BAND <= strips.count; b += stride) findSpots(average(strips, b, 0, false), b, spots);
  // Spots that line up down the picture belong together. Try the tallest groups first.
  for (int tries = 0; tries < 12; tries++) {
    std::vector<int> best;
    for (size_t i = 0; i < spots.size(); i++) {
      std::vector<int> g{int(i)};
      for (size_t k = i + 1; k < spots.size(); k++) {
        const Spot &s = spots[k], &last = spots[g.back()];
        const int gap = s.band - last.band;
        if (gap > 0 && gap <= 2 * BAND && std::fabs(s.start - last.start) < gap * 1.6f + 2 * last.module &&
            std::fabs(s.module / spots[i].module - 1) < .06f) {
          g.push_back(k);
        }
      }
      if (g.size() > best.size()) best = g;
    }
    if (best.size() < 3) return "";
    std::vector<Spot> group;
    for (int i : best) group.push_back(spots[i]);
    if (uint64_t code = readGroup(strips, group, sure, outOfTime)) {
      std::string digits(12, '0');
      for (int i = 11; i >= 0; i--, code /= 10) digits[i] = char('0' + code % 10);
      return digits;
    }
    std::erase_if(spots, [&](const Spot &s) {
      return std::any_of(group.begin(), group.end(), [&](const Spot &g) {
        return s.band == g.band && std::fabs(s.start - g.start) < 2 * g.module && std::fabs(s.module / g.module - 1) < .06f;
      });
    });
  }
  return "";
}

}  // namespace blurry
#endif
