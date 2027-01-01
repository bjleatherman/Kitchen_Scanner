#include "setup_portal.h"

#include <Arduino.h>
#include <ArduinoJson.h>
#include <DNSServer.h>
#include <WebServer.h>
#include <WiFi.h>

#include <algorithm>
#include <atomic>
#include <vector>

#include "camera.h"
#include "camera_power.h"
#include "camera_reader.h"
#include "feedback.h"
#include "firmware_version.h"
#include "saved.h"
#include "scanner.h"
#include "screen.h"
#include "setup_code.h"
#include "setup_page.h"
#include "uploader.h"
#include "wifi_help.h"

namespace setup_portal {
namespace {

using wifi_help::Trouble;

constexpr uint32_t GIVE_UP_AFTER_MS = 10 * 60 * 1000;
constexpr uint32_t JOIN_WITHIN_MS = 25 * 1000;

enum class Step { Form, Joining, Pairing, Done };

WebServer server(80);
DNSServer dns;
std::vector<std::string> networks;  // strongest first

// What is being tried. The trying task owns everything but `step` until it goes back to Form.
std::atomic<Step> step{Step::Form};
std::string ssid, password, code;
std::string problem;
const char *field = "";  // the input that the problem is about
bool passwordWorks = false;  // `password` is worth keeping for `ssid`
bool paired = false;
uint32_t lastUsed = 0;
bool doneSeen = false;

std::atomic<int> failReason{0}, failures{0};

int findNetworks(const std::string &home) {
  const int found = WiFi.scanNetworks();
  int channel = 0;
  for (int i = 0; i < found; i++) {
    const std::string name = WiFi.SSID(i).c_str();
    if (name.empty()) continue;
    if (!channel || (name == home && std::find(networks.begin(), networks.end(), name) == networks.end())) {
      channel = WiFi.channel(i);
    }
    if (std::find(networks.begin(), networks.end(), name) == networks.end()) networks.push_back(name);
  }
  WiFi.scanDelete();
  return channel ? channel : 1;
}

// Joins the network, or says why not.
Trouble join() {
  failures = 0;
  Trouble last = Trouble::Weak;
  int seen = 0, blamed = 0;
  WiFi.setAutoReconnect(false);
  WiFi.disconnect();
  delay(100);
  failures = 0;
  WiFi.begin(ssid.c_str(), password.empty() ? nullptr : password.c_str());
  for (const uint32_t start = millis(); millis() - start < JOIN_WITHIN_MS; delay(50)) {
    if (WiFi.status() == WL_CONNECTED) return Trouble::None;
    if (failures == seen) continue;
    seen = failures;
    const Trouble now = wifi_help::fromReason(failReason);
    if (now == Trouble::None) continue;
    blamed = now == last ? blamed + 1 : 1;
    last = now;
    // One failure can be bad luck. The same one again is an answer.
    if (now != Trouble::Weak && blamed >= 2) break;
    delay(500);
    WiFi.reconnect();
  }
  if (WiFi.STA.connected()) return Trouble::NoAddress;
  return last;
}

// Looks for the site's setup QR code, with everything this build reads barcodes with.
#ifdef CAMERA_READER
bool cameraWorks = false;
void startLooking() {
  if (cameraWorks) camera_reader::beginSetup();
}
void stopLooking() {
  if (cameraWorks) camera_reader::stop();
}
bool nextQr(std::string &text) { return scanner::read(text) || (cameraWorks && camera_reader::nextSetup(text)); }
#else
void startLooking() {}
void stopLooking() {}
bool nextQr(std::string &text) { return scanner::read(text); }
#endif

void fail(const std::string &why, const char *where) {
  problem = why;
  field = where;
  step = Step::Form;
}

void failTrying(const std::string &why, const char *where) {
  startLooking();
  fail(why, where);
}

void tryIt(void *) {
  stopLooking();
  const Trouble trouble = join();
  if (trouble != Trouble::None) {
    WiFi.disconnect();
    const bool wrongName = trouble == Trouble::NotFound || trouble == Trouble::Security;
    failTrying(wifi_help::explain(trouble, ssid, password), wrongName ? "network" : trouble == Trouble::Password ? "password" : "");
    return vTaskDelete(nullptr);
  }
  saved::saveNetwork(ssid, password);
  passwordWorks = true;
  if (!code.empty()) {
    step = Step::Pairing;
    std::string token;
    int status = 0;
    for (int tries = 0; tries < 3; tries++) {
      if (tries) delay(2000);
      status = uploader::pair(code, token);
      if (status > 0 && status < 500) break;
    }
    if (status != 200 || token.empty()) {
      if (status == 429) {
        failTrying("Too many tries. Wait a minute, then tap Connect again.", "");
      } else if (status > 0 && status < 500) {
        code.clear();
        failTrying("The Wi-Fi works, but that pairing code is wrong or has expired. Get a new one from the website.", "code");
      } else {
        failTrying("Joined " + ssid + ", but couldn't reach the website. Check that this Wi-Fi has internet, then try again.", "");
      }
      return vTaskDelete(nullptr);
    }
    saved::saveToken(token);
  }
  step = Step::Done;
  vTaskDelete(nullptr);
}

void sendState() {
  lastUsed = millis();
  const Step now = step;
  JsonDocument doc;
  doc["step"] = now == Step::Form ? "form" : now == Step::Joining ? "joining" : now == Step::Pairing ? "pairing" : "done";
  doc["ssid"] = ssid;
  doc["paired"] = paired;
  const JsonArray list = doc["networks"].to<JsonArray>();
  for (const std::string &name : networks) list.add(name);
  if (now == Step::Form) {
    doc["problem"] = problem;
    doc["field"] = field;
    // Say that these are kept, never what they are: anyone nearby can join this network.
    doc["keeps_password"] = passwordWorks;
    doc["has_code"] = !code.empty();
  }
  String text;
  serializeJson(doc, text);
  server.sendHeader("Cache-Control", "no-store");
  server.send(200, "application/json", text);
  if (now == Step::Done) doneSeen = true;
}

// An empty password or code means the one from last time, if there is one.
void startTrying(const std::string &network, const std::string &typed, const std::string &typedCode) {
  const std::string wanted = wifi_help::bestName(network, networks);
  if (!typed.empty() || wanted != ssid) {
    password = typed;
    passwordWorks = false;
  }
  ssid = wanted;
  if (!typedCode.empty()) code = typedCode;
  if (ssid.empty() || ssid.size() > 32) {
    fail("Choose your Wi-Fi network.", "network");
  } else if (const std::string wrong = wifi_help::passwordProblem(password); !wrong.empty()) {
    fail(wrong, "password");
  } else if (code.empty() && !paired) {
    fail("Enter the pairing code from the website.", "code");
  } else {
    problem.clear();
    field = "";
    step = Step::Joining;
    if (xTaskCreatePinnedToCore(tryIt, "setup", 12 * 1024, nullptr, 1, nullptr, 0) != pdPASS) {
      fail("Something went wrong. Unplug the scanner, plug it back in and try again.", "");
    }
  }
}

void tryTyped() {
  String typedCode = server.arg("code");
  typedCode.trim();
  // Otherwise this is a second tap.
  if (step == Step::Form) startTrying(server.arg("ssid").c_str(), server.arg("password").c_str(), typedCode.c_str());
  sendState();
}

// Tries a QR code once, however long it is held up. Showing it again after a pause tries it again.
void watchForQr(bool justFailed) {
  constexpr uint32_t AWAY_MS = 3000;
  static std::string last;
  static uint32_t lastSeen = 0;
  if (justFailed) lastSeen = millis();
  std::string text;
  if (!nextQr(text) || step != Step::Form) return;
  SetupCode read;
  if (!parseSetupCode(text, read)) return;
  const bool stillThere = text == last && millis() - lastSeen < AWAY_MS;
  last = text;
  lastSeen = millis();
  if (stillThere) return;
  feedback::show(feedback::Event::CodeRead);
  if (read.password.empty()) passwordWorks = false;
  password.clear();  // an open network's code has none, which must not mean the one from last time
  startTrying(read.ssid, read.password, read.code);
}

}  // namespace

void run(const std::string &why) {
  problem = why;
  const saved::Config config = saved::load();
  ssid = config.ssid;
  password = config.password;
  passwordWorks = !ssid.empty() && why.empty();
  paired = !config.token.empty();
  feedback::setBase(feedback::Base::Setup);
  feedback::update();

  WiFi.persistent(false);
  WiFi.mode(WIFI_AP_STA);  // station mode is needed to look for networks, and to try one
  WiFi.onEvent(
      [](arduino_event_id_t, arduino_event_info_t info) {
        failReason = info.wifi_sta_disconnected.reason;
        failures++;
      },
      ARDUINO_EVENT_WIFI_STA_DISCONNECTED);
  // The radio can only be on one channel. Starting on the home network's makes it less likely that
  // the phone drops off when the scanner joins it.
  WiFi.softAP("Kitchen Scanner", nullptr, findNetworks(ssid));
  dns.start(53, "*", WiFi.softAPIP());  // sends every address here, so phones open the page by themselves
  server.on("/", HTTP_GET, [] { server.send(200, "text/html", SETUP_PAGE); });
  server.on("/state", HTTP_GET, sendState);
  server.on("/try", HTTP_POST, tryTyped);
  server.onNotFound([] {
    server.sendHeader("Location", "http://" + WiFi.softAPIP().toString() + "/");
    server.send(302);
  });
  server.begin();
#ifdef CAMERA_READER
  cameraWorks = camera::begin();
#endif
  scanner::begin();
  startLooking();

  Step shown = Step::Form;
  uint32_t doneAt = 0;
  while (true) {
    dns.processNextRequest();
    server.handleClient();
    firmware_version::answerMonitor();
    const Step now = step;
#ifdef CAMERA_READER
    // It looks for 4 seconds out of 16, unless the scanner module can read the code instead.
    static CameraPower power;
    CameraPower::Scene scene;
    scene.module = scanner::connected() || now != Step::Form;
    camera::setAwake(power.update(millis(), scene, false));
#endif
    watchForQr(now == Step::Form && now != shown);
    if (now != shown) {
      if (now == Step::Form) feedback::show(feedback::Event::NeedsYou);
      if (now == Step::Done) {
        feedback::show(feedback::Event::Added);
        doneAt = millis();
      }
      feedback::setBase(now == Step::Form ? feedback::Base::Setup : feedback::Base::Connecting);
      shown = now;
    }
    if (screen::wantsText()) {
      screen::show({now == Step::Form ? "Setup" : now == Step::Done ? "Setup done" : "Joining your Wi-Fi", "", "On your phone, join",
                    "Wi-Fi Kitchen Scanner", "or show the site's", "QR code.", "", WiFi.softAPIP().toString().c_str()});
    }
    screen::update();
    feedback::update();
    // Give the phone time to hear the good news, even if it dropped off for a moment.
    if (now == Step::Done && millis() - doneAt > (doneSeen ? 2000 : 15000)) break;
    if (now == Step::Form && paired && millis() - lastUsed > GIVE_UP_AFTER_MS) break;
    delay(2);
  }
  ESP.restart();
  while (true) delay(1000);
}

}  // namespace setup_portal
