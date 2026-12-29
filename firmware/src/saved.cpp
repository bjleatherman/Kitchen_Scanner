#include "saved.h"

#include <Arduino.h>
#include <Preferences.h>

namespace saved {
namespace {

std::string get(Preferences &p, const char *key) { return p.isKey(key) ? p.getString(key).c_str() : ""; }

template <typename Change>
void change(Change apply) {
  Preferences p;
  p.begin("scanner", false);
  apply(p);
  p.end();
}

}  // namespace

Config load() {
  Config c;
  change([&](Preferences &p) {
    c.ssid = get(p, "ssid");
    c.password = get(p, "password");
    c.pairingCode = get(p, "code");
    c.token = get(p, "token");
  });
  return c;
}

void saveNetwork(const std::string &ssid, const std::string &password) {
  change([&](Preferences &p) {
    p.putString("ssid", ssid.c_str());
    p.putString("password", password.c_str());
  });
}

void savePairingCode(const std::string &code) {
  change([&](Preferences &p) {
    p.remove("token");
    p.putString("code", code.c_str());
  });
}

void saveToken(const std::string &token) {
  change([&](Preferences &p) {
    p.putString("token", token.c_str());
    p.remove("code");
  });
}

void dropPairingCode() {
  change([](Preferences &p) { p.remove("code"); });
}

void restartIntoSetup(const char *problem) {
  change([&](Preferences &p) {
    p.putBool("setup", true);
    p.putString("problem", problem);
  });
  ESP.restart();
}

bool takeSetupRequest(std::string &problem) {
  bool asked = false;
  change([&](Preferences &p) {
    asked = p.getBool("setup", false);
    problem = get(p, "problem");
    p.remove("setup");
    p.remove("problem");
  });
  return asked;
}

}  // namespace saved
