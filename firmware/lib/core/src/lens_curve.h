#pragma once
#include <algorithm>
#include <cmath>

// Where a movable lens has to be for a distance. By optics, how far it moves out goes with one over
// the distance, so two measured points are enough to know all of them. The focus test measures them.
struct LensCurve {
  struct Point {
    float mm, step;
  };
  static constexpr int MOST = 4;
  Point points[MOST] = {};
  int count = 0;

  // A GUESS until something is measured, from positions given for another OV5640 in
  // https://github.com/ankurphutela/ESP32-OV5640-AF: about 170 of 255 at 10 cm, and 15 far away.
  static constexpr float FAR_STEP = 15, PER_MM = 16000;

  // A new measurement takes the place of an old one at about the same distance.
  void add(float mm, float step) {
    int at = 0;
    for (int i = 1; i < count; i++) {
      if (std::fabs(points[i].mm - mm) < std::fabs(points[at].mm - mm)) at = i;
    }
    const bool replace = count == MOST || (count && std::fabs(points[at].mm - mm) < .25f * mm);
    points[replace ? at : count++] = {mm, step};
  }

  int stepAt(float mm) const {
    float a = FAR_STEP, b = PER_MM;
    if (count == 1) {
      b = std::max(0.f, points[0].step - a) * points[0].mm;
    } else if (count > 1) {
      float x = 0, y = 0, xx = 0, xy = 0;
      for (int i = 0; i < count; i++) {
        const float u = 1 / points[i].mm;
        x += u, y += points[i].step, xx += u * u, xy += u * points[i].step;
      }
      b = (count * xy - x * y) / (count * xx - x * x);
      a = (y - b * x) / count;
    }
    return std::clamp(int(std::lround(a + b / mm)), 0, 255);
  }
};

// The sharpest position, which may lie between two that were tried: the top of the parabola through
// the best one and its neighbors.
inline float sharpestStep(const int *steps, const unsigned long *sharpness, int count) {
  const int best = int(std::max_element(sharpness, sharpness + count) - sharpness);
  if (best == 0 || best == count - 1) return steps[best];
  const double x0 = steps[best - 1] - steps[best], x2 = steps[best + 1] - steps[best];
  const double y0 = double(sharpness[best - 1]) - sharpness[best], y2 = double(sharpness[best + 1]) - sharpness[best];
  // y = p x^2 + q x through (x0, y0), (0, 0), (x2, y2)
  const double p = (y0 / x0 - y2 / x2) / (x0 - x2), q = y0 / x0 - p * x0;
  return p < 0 ? steps[best] + std::clamp(-q / (2 * p), x0, x2) : steps[best];
}
