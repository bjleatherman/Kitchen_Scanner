#include "wifi_help.h"

#include <algorithm>

namespace wifi_help {
namespace {

std::string trim(const std::string &s) {
  const size_t from = s.find_first_not_of(" \t");
  return from == std::string::npos ? "" : s.substr(from, s.find_last_not_of(" \t") - from + 1);
}

std::string plain(const std::string &s) {
  std::string out = trim(s);
  std::transform(out.begin(), out.end(), out.begin(), [](char c) { return c >= 'A' && c <= 'Z' ? char(c + 32) : c; });
  return out;
}

}  // namespace

Trouble fromReason(int reason) {
  switch (reason) {
    case 14:   // a message was signed with the wrong key
    case 15:   // the router stopped answering once it saw the wrong key
    case 202:  // refused
    case 204:  // as 15, noticed by this side
      return Trouble::Password;
    case 201: return Trouble::NotFound;
    case 18: case 19: case 20: case 21: case 22: case 23: case 24: case 29:
    case 210: case 211:
      return Trouble::Security;
    case 8: return Trouble::None;  // this side hung up, to try again
    default: return Trouble::Weak;
  }
}

std::string bestName(const std::string &typed, const std::vector<std::string> &seen) {
  if (std::find(seen.begin(), seen.end(), typed) != seen.end()) return typed;
  for (const std::string &name : seen) {
    if (plain(name) == plain(typed)) return name;
  }
  return typed;
}

std::string passwordProblem(const std::string &password) {
  if (password.empty() || (password.size() >= 8 && password.size() <= 63)) return "";
  return "Wi-Fi passwords have 8 to 63 characters, and this one has " + std::to_string(password.size()) + ".";
}

std::string explain(Trouble trouble, const std::string &network, const std::string &password) {
  switch (trouble) {
    case Trouble::Password:
      if (password.empty()) return network + " needs a password.";
      if (trim(password) != password) return network + " didn't accept that password. It has a space at the start or end.";
      return network + " didn't accept that password. Tap Show to check it. Capitals matter.";
    case Trouble::NotFound:
      return "Can't find " + network + ". Check its name, and that it's a 2.4 GHz network. The scanner can't see 5 GHz ones.";
    case Trouble::Security:
      return network + " uses a security type the scanner can't join. Set the router to WPA2, or WPA2 and WPA3 together.";
    case Trouble::NoAddress:
      return "The password is right, but " + network + " didn't give the scanner an address. Restart the router and try again.";
    default: return "Couldn't join " + network + ". Move the scanner closer to the router and try again.";
  }
}

}  // namespace wifi_help
