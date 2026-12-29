#include <Arduino.h>
#include <WiFi.h>
#include <esp_timer.h>

#include "barcode.h"
#include "camera.h"
#include "config.h"
#include "distance.h"
#include "feedback.h"
#include "saved.h"
#include "scan_gate.h"
#include "scanner.h"
#include "setup_portal.h"
#include "uploader.h"

#ifdef BENCH_SCANNER_ONLY

// Prints every read, to check the scanner's range and speed before buying the other parts.
void setup() {
  Serial.begin(115200);
  scanner::begin();
}

void loop() {
  static uint32_t last = 0;
  std::string raw;
  if (scanner::read(raw)) {
    const std::string gtin = parseBarcode(raw);
    Serial.printf("%8lu ms (+%lu)  %s  ->  %s\n", millis(), millis() - last, raw.c_str(),
                  gtin.empty() ? "not a product barcode" : gtin.c_str());
    last = millis();
  }
  delay(1);
}

#else

using feedback::Event;

static ScanGate gate;
static bool sensorWorking = false;
static std::string photoOnlyScan;  // sent for the item now in view, if its barcode would not read

static uint64_t nowMs() { return esp_timer_get_time() / 1000; }

static void onCode(const std::string &raw) {
  const std::string gtin = parseBarcode(raw);
  switch (gate.onCode(nowMs(), gtin)) {
    case ScanGate::Read::Accepted: {
      // Beep before the photo and the network, so the user can let go straight away.
      feedback::show(Event::CodeRead);
      feedback::update();
      if (uploader::submit(gtin, camera::take(), photoOnlyScan).empty()) feedback::show(Event::Failed);
      photoOnlyScan.clear();
      break;
    }
    case ScanGate::Read::Repeat: feedback::show(Event::Repeat); break;
    case ScanGate::Read::StillShowing:
    case ScanGate::Read::Dropped: break;
  }
}

static void watchBootButton() {
  static uint32_t pressedAt = 0;
  if (digitalRead(PIN_BOOT_BUTTON) == HIGH) {
    pressedAt = 0;
  } else if (!pressedAt) {
    pressedAt = millis() | 1;
  } else if (millis() - pressedAt > HOLD_FOR_SETUP_MS) {
    saved::restartIntoSetup("");
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_BOOT_BUTTON, INPUT_PULLUP);
  feedback::begin();

  std::string problem;
  const bool asked = saved::takeSetupRequest(problem);
  const saved::Config config = saved::load();
  if (asked || config.ssid.empty() || (config.token.empty() && config.pairingCode.empty())) {
    setup_portal::run(problem);
  }

  scanner::begin();
  sensorWorking = distance::begin();
  if (!sensorWorking) log_e("Distance sensor not found, so no scans will be accepted. Check its wiring.");
  if (!camera::begin()) log_e("Camera not found. Scans still work, without photos.");
  uploader::begin();
}

void loop() {
  watchBootButton();

  int mm;
  if (sensorWorking && distance::read(mm)) gate.onDistance(nowMs(), mm);
  gate.tick(nowMs());
  if (!gate.itemPresent()) photoOnlyScan.clear();

  std::string raw;
  if (scanner::read(raw)) onCode(raw);

  if (gate.photoDue(nowMs())) {
    camera::Photo photo = camera::take();
    if (photo.jpeg) {
      feedback::show(Event::PhotoTaken);
      photoOnlyScan = uploader::submit("", photo, "");
    }
  }

  uploader::Settings settings;
  if (uploader::newSettings(settings)) {
    gate.configure(settings.gate);
    feedback::setSound(settings.sound);
  }
  Event event;
  if (uploader::nextResult(event)) feedback::show(event);

  feedback::setBase(!sensorWorking || uploader::refused() ? feedback::Base::Broken
                    : gate.itemPresent()                  ? feedback::Base::ItemSeen
                    : WiFi.status() != WL_CONNECTED       ? feedback::Base::Connecting
                                                          : feedback::Base::Ready);
  feedback::update();
  delay(1);
}

#endif
