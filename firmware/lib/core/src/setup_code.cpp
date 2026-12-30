#include "setup_code.h"

namespace {

int hexDigit(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  return -1;
}

bool decode(const std::string &in, std::string &out) {
  out.clear();
  for (size_t i = 0; i < in.size(); i++) {
    if (in[i] != '%') {
      out += in[i];
      continue;
    }
    if (i + 2 >= in.size()) return false;
    const int high = hexDigit(in[i + 1]), low = hexDigit(in[i + 2]);
    if (high < 0 || low < 0 || !(high | low)) return false;
    out += char(high * 16 + low);
    i += 2;
  }
  return true;
}

}  // namespace

bool parseSetupCode(const std::string &raw, SetupCode &out) {
  if (raw.compare(0, 4, "KS1:") != 0) return false;
  const size_t a = raw.find(':', 4);
  const size_t b = a == std::string::npos ? a : raw.find(':', a + 1);
  if (b == std::string::npos || raw.find(':', b + 1) != std::string::npos) return false;
  SetupCode read;
  read.code = raw.substr(4, a - 4);
  if (read.code.empty() || read.code.size() > 20) return false;
  if (!decode(raw.substr(a + 1, b - a - 1), read.ssid) || !decode(raw.substr(b + 1), read.password)) return false;
  if (read.ssid.empty() || read.ssid.size() > 32 || read.password.size() > 63) return false;
  out = read;
  return true;
}
