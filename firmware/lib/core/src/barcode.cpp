#include "barcode.h"

#include <cctype>

namespace {

bool isDigit(char c) { return c >= '0' && c <= '9'; }

size_t countDigits(const std::string &s, size_t from) {
  size_t n = 0;
  while (from + n < s.size() && isDigit(s[from + n])) n++;
  return n;
}

bool isBarcodeLength(size_t n) { return n == 8 || n == 12 || n == 13 || n == 14; }

bool checkDigitOk(const std::string &digits) {
  int sum = 0;
  for (size_t i = 0; i < digits.size(); i++) {
    int d = digits[digits.size() - 1 - i] - '0';
    sum += i % 2 == 0 ? d : d * 3;
  }
  return sum % 10 == 0;
}

// Expands an 8-digit UPC-E code to UPC-A. The check digit stays the same.
std::string expandUpcE(const std::string &e) {
  const std::string s = e.substr(0, 1), d = e.substr(1, 6), check = e.substr(7);
  const char last = d[5];
  if (last <= '2') return s + d.substr(0, 2) + last + "0000" + d.substr(2, 3) + check;
  if (last == '3') return s + d.substr(0, 3) + "00000" + d.substr(3, 2) + check;
  if (last == '4') return s + d.substr(0, 4) + "00000" + d[4] + check;
  return s + d.substr(0, 5) + "0000" + last + check;
}

std::string trim(const std::string &s) {
  size_t a = 0, b = s.size();
  while (a < b && std::isspace(static_cast<unsigned char>(s[a]))) a++;
  while (b > a && std::isspace(static_cast<unsigned char>(s[b - 1]))) b--;
  return s.substr(a, b - a);
}

bool startsWithNoCase(const std::string &s, const char *prefix) {
  for (size_t i = 0; prefix[i]; i++) {
    if (i >= s.size() || std::tolower(static_cast<unsigned char>(s[i])) != prefix[i]) return false;
  }
  return true;
}

// GS1 QR codes look like https://example.com/01/09506000134352
std::string fromWebAddress(const std::string &s) {
  const std::string path = s.substr(0, s.find_first_of("?#"));
  size_t at = path.find("://") + 3;
  while ((at = path.find("/01/", at)) != std::string::npos) {
    at += 4;
    const size_t n = countDigits(path, at);
    const bool ends = at + n == path.size() || !std::isalnum(static_cast<unsigned char>(path[at + n]));
    if (isBarcodeLength(n) && ends) return path.substr(at, n);
    at -= 1;  // the slash may start the next match
  }
  return "";
}

std::string findDigits(const std::string &s) {
  const size_t n = countDigits(s, 0);
  if (n == s.size() && isBarcodeLength(n)) return s;
  if (startsWithNoCase(s, "http://") || startsWithNoCase(s, "https://")) return fromWebAddress(s);
  // GS1 DataMatrix: (01) or 01, then 14 digits
  const size_t start = s.rfind("(01)", 0) == 0 ? 4 : s.rfind("01", 0) == 0 ? 2 : 0;
  if (start && countDigits(s, start) >= 14) return s.substr(start, 14);
  return "";
}

}  // namespace

std::string parseBarcode(const std::string &raw) {
  std::string digits = findDigits(trim(raw));
  if (digits.empty()) return "";
  if (digits.size() == 8 && digits[0] <= '1') {
    const std::string expanded = expandUpcE(digits);
    if (checkDigitOk(expanded)) digits = expanded;
  }
  if (!checkDigitOk(digits) || digits.find_first_not_of('0') == std::string::npos) return "";
  if (digits.size() == 14) return digits[0] == '0' ? digits.substr(1) : digits;
  return std::string(13 - digits.size(), '0') + digits;
}
