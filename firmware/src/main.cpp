#include <Arduino.h>
#include <WiFi.h>
#include <esp_camera.h>
#include <esp_timer.h>

#include "barcode.h"
#include "button_press.h"
#include "camera.h"
#include "camera_power.h"
#include "camera_reader.h"
#include "camera_reads.h"
#include "config.h"
#include "distance.h"
#include "feedback.h"
#include "firmware_version.h"
#include "focus.h"
#include "photo_countdown.h"
#include "preview.h"
#include "saved.h"
#include "scan_gate.h"
#include "scanner.h"
#include "screen.h"
#include "setup_portal.h"
#include "shake_check.h"
#include "two_readers.h"
#include "uploader.h"

// The distance sensor's driver needs more than the usual 8 KB.
SET_LOOP_TASK_STACK_SIZE(16 * 1024);

#ifdef CAMERA_READER
constexpr uint32_t CAMERA_PHOTO_AFTER_MS = 6000;
// Shorter with the scanner module, but still long enough for the camera to try what the module can't read.
constexpr uint32_t MODULE_PHOTO_AFTER_MS = 4000;
static uint32_t photoWait() { return scanner::connected() ? MODULE_PHOTO_AFTER_MS : CAMERA_PHOTO_AFTER_MS; }

// Shows when to hold still: a blink as each picture is taken, unless the scanner module does the reading, and lights that fill up until the
// photo that is sent when nothing reads.
static void showProgress(const ScanGate &gate, uint64_t now, bool tick) {
  static uint32_t taken = 0;
  const uint32_t latest = camera_reader::status().taken;
  if (latest != taken && !scanner::connected() && gate.itemPresent() && !gate.leftThere(now)) feedback::pictureTaken(tick);
  taken = latest;
  const int progress = gate.photoProgress(now);
  feedback::setCountdown(progress < 0 ? 0 : min(LIGHT_COUNT, progress * (LIGHT_COUNT + 1) / 100));
}
#endif

#ifdef CAMERA_READER
// Prints how long the first read of an item took, from when the distance sensor saw it come close.
class ReadTimer {
 public:
  void update(bool present) {
    if (present && !present_) since_ = millis(), pictures_ = camera_reader::status().taken, waiting_ = true;
    present_ = present;
  }
  void report() {
    if (!present_ || !waiting_) return;
    waiting_ = false;
    const camera_reader::Status s = camera_reader::status();
    Serial.printf("         took %.1f s from coming close, %lu pictures (%lu ms to unpack one, %lu ms to search it)\n",
                  (millis() - since_) / 1000.0, s.taken - pictures_, s.unpackMs, s.searchMs);
  }

 private:
  bool present_ = false, waiting_ = false;
  uint32_t since_ = 0, pictures_ = 0;
};
#endif

#if defined(CAMERA_READER) || !defined(BENCH_SCANNER_ONLY)
// What every build shows on the debug screen.
static ScreenInfo screenInfo(const char *state, bool hasDistance, int mm, const CameraPower &power) {
  ScreenInfo info;
  info.state = state;
  info.wifi = WiFi.status() == WL_CONNECTED;
  if (info.wifi) {
    info.signal = WiFi.RSSI();
    info.address = WiFi.localIP().toString().c_str();
  }
  info.hasDistance = hasDistance;
  info.mm = mm;
  info.module = scanner::connected();
  info.camera = !camera::ready() ? "none" : camera::awake() ? "on" : power.resting() ? "resting" : "asleep";
  info.lens = focus::position();
#ifdef CAMERA_READER
  info.sharpness = camera_reader::status().sharpness;
#endif
  const std::string version = firmware_version::FOR_SITE;
  info.version = version.substr(0, version.find(' '));
  return info;
}
#endif

#if defined(BENCH_SCANNER_ONLY) && defined(CAMERA_READER)

// Prints every read and shows the camera's view on a phone. Never joins your Wi-Fi.
static bool working = false, hasDistance = false;
static ScanGate gate;  // only to time the photo that the real builds would take
static CameraPower power;
constexpr int CLOSE_MM = 250;  // the lights turn white, to light up the barcode

void setup() {
  Serial.begin(115200);
  feedback::begin();
  delay(2000);  // time for the computer to notice the port, so the first lines are not lost
  firmware_version::print();
  screen::begin();
  // Shows whether the lights and buzzer are wired up: green, amber, then red, each
  // with its own sound.
  Serial.println("Testing the lights and buzzer");
  for (const auto event : {feedback::Event::Added, feedback::Event::NeedsYou, feedback::Event::Failed}) {
    feedback::show(event);
    for (const uint32_t start = millis(); millis() - start < 1000; delay(1)) feedback::update();
  }
  // Small buzzers are loudest near 4000 Hz, much louder than the beeps above.
  Serial.println("Buzzer: three loud beeps");
  for (int i = 0; i < 3; i++) {
    ledcWriteTone(PIN_BUZZER, 4000);
    delay(400);
    ledcWriteTone(PIN_BUZZER, 0);
    delay(200);
  }
  Serial.println("Starting the camera");
  working = camera::begin();
  if (working && !camera_reader::begin()) {
    working = false;
  }
  hasDistance = distance::begin();
  scanner::begin();
  preview::begin();
}

void loop() {
  const char key = firmware_version::answerMonitor();
  camera::answerMonitor(key);
  scanner::answerMonitor(key);
  static uint32_t lastReport = 0, lastPictures = 0;
  static std::string lastRead;
  static ReadTimer timer;
  timer.update(gate.itemPresent());
  camera_reader::Read read;
  static TwoReaders readers;
  if (working && camera_reader::next(read)) {
    power.cameraRead(millis());
    lastRead = read.gtin;
    gate.onCode(millis(), lastRead);
    feedback::show(feedback::Event::CodeRead);
    Serial.printf("%8lu ms  READ %s (%s)\n", millis(), read.gtin, read.sure ? "sure" : "needs a second look");
    // The real builds take an unsure read only once a second picture agrees.
    static CameraReads reads;
    if (reads.trust(millis(), lastRead, read.sure)) timer.report();
  }
  std::string raw;
  if (scanner::read(raw)) {
    const std::string gtin = parseBarcode(raw);
    Serial.printf("%8lu ms  SCANNER MODULE READ %s\n", millis(), gtin.empty() ? "something that isn't a product barcode" : gtin.c_str());
    if (!gtin.empty()) {
      lastRead = gtin;
      if (gate.itemPresent()) readers.moduleRead(millis(), gtin);
      gate.onCode(millis(), gtin);
      feedback::show(feedback::Event::CodeRead);
    }
  }
  static int mm = ScanGate::NOTHING;
  static ScanGate::Config usual;
  usual.presentMm = CLOSE_MM;
  usual.photoAfterMs = photoWait();  // the scanner module can turn up, or go quiet, at any time
  gate.configure(usual);
  if (hasDistance && distance::read(mm)) {
    camera::setDistance(mm);
    gate.onDistance(millis(), mm);
  }
  gate.tick(millis());
  if (!gate.itemPresent()) readers.nothingClose();
  camera::setAwake(power.update(
      millis(), {hasDistance, gate.itemPresent(), gate.leftThere(millis()), scanner::connected(), readers.moduleHasRead()}, camera::testing()));
  if (working && gate.photoDue(millis())) {
    feedback::show(feedback::Event::PhotoTaken);
    Serial.println("PHOTO: nothing read in time. The real builds would start the countdown now, if set to do so by themselves.");
  }
  if (millis() - lastReport >= 2000) {
    const camera_reader::Status s = camera_reader::status();
    if (working && !camera::awake()) {
      Serial.printf("camera asleep%s\n", power.resting() ? ", and resting because it has been on a lot" : "");
    } else if (working) {
      Serial.printf("looking: %.1f pictures/s, %lu ms to unpack one, %lu ms to search it, sharpness %lu, focus %s, camera %x\n",
                    (s.pictures - lastPictures) * 1000.0 / (millis() - lastReport), s.unpackMs, s.searchMs, s.sharpness, focus::state(),
                    esp_camera_sensor_get()->id.PID);
    } else {
      // Repeated, because the monitor loses its connection when the board restarts.
      Serial.print(*camera::problem() ? camera::problem()
                                      : "The camera works, but there is not enough memory to read barcodes.\n");
    }
    Serial.println(scanner::connected() ? "         scanner module: connected" : "         no scanner module");
    if (!hasDistance) {
      Serial.println("         no distance sensor");
    } else if (mm == ScanGate::NOTHING) {
      Serial.println("         distance sensor: nothing close");
    } else {
      Serial.printf("         distance sensor: %d mm, moved %d mm in 2 s%s\n", mm, gate.hand().movement(millis()),
                    gate.hand().still(millis()) ? ", as still as a lid" : "");
    }
    lastPictures = s.pictures;
    lastReport = millis();
  }
  feedback::setBase(!working             ? feedback::Base::Broken
                    : gate.itemPresent() || camera::testing() ? feedback::Base::ItemSeen
                                                              : feedback::Base::Ready);
  showProgress(gate, millis(), true);
  feedback::update();
  // All lights sleep and wake together. Without a distance sensor nothing could wake the module, so
  // then it never rests.
  scanner::setAwake(!feedback::asleep() || !hasDistance);
  preview::update(lastRead);
  if (gate.itemPresent() || camera::testing()) screen::wake();
  if (screen::wantsText()) {
    ScreenInfo info = screenInfo(camera::testing() ? "Focus test" : gate.itemPresent() ? "Something is close" : "Ready (bench)",
                                 hasDistance, mm, power);
    info.code = lastRead;
    screen::show(info.lines(millis()));
  }
  screen::update();
  delay(1);
}

#elif defined(BENCH_SCANNER_ONLY)

// Prints every read, to check the scanner's range and speed before buying the other parts.
void setup() {
  Serial.begin(115200);
  firmware_version::print();
  scanner::begin();
}

void loop() {
  firmware_version::answerMonitor();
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

// An unknown item is photographed once the person has turned its front to the camera.
static PhotoCountdown turning;
static std::string lastScan;         // the newest one sent, the only one worth asking about
static std::string turningScan;      // the scan the photo is for. Empty if no barcode was read
static camera::Photo barcodeSide;    // sent too when no barcode was read, for a second try on the site
static bool alreadyAsked = false;    // about the item now in view
static ScanGate::PhotoStart photoStart = ScanGate::PhotoStart::Automatic;  // set on the site
static ShakeCheck shakes;
static bool shaken = false;
static uint64_t lastReadAt = 0;
static CameraPower cameraPower;
// A photo that waits for the camera to wake up.
static struct {
  bool due = false;
  PhotoCountdown::Why why;
  uint64_t since;
} waking;
constexpr uint64_t WAKE_WITHIN_MS = 5000;
// The countdown is over, and the camera is focusing on the front of the package under white lights.
static bool shooting = false;
static uint64_t shootingSince = 0;
constexpr uint64_t FOCUS_WITHIN_MS = 5500;
static bool counting() { return turning.running() || shooting; }
constexpr uint64_t NO_SHAKES_AFTER_READ_MS = 3000;  // moving a scanned item away can look like shaking

// For the debug screen.
static std::string lastCode, lastResult;
static int lastMm = ScanGate::NOTHING;

#ifdef CAMERA_READER
static CameraReads cameraReads;
static TwoReaders readers;
static bool hasDistance = false;
static ScanGate::Config gateSettings;  // as set on the site
#endif
static const char *nameOf(Event event) {
  switch (event) {
    case Event::Added: return "added";
    case Event::Repeat: return "ignored, just scanned";
    case Event::NeedsYou: return "needs you on the site";
    case Event::Saved: return "saved, sent later";
    default: return "failed";
  }
}

#ifdef CAMERA_READER
// The camera needs longer to read a barcode, so wait longer before calling it unreadable.
static void configureGate() {
  ScanGate::Config config = gateSettings;
  config.photoAfterMs = max(config.photoAfterMs, photoWait());
  gate.configure(config);
}
#endif

static uint64_t nowMs() { return esp_timer_get_time() / 1000; }

static void stopTurning() {
  turning.cancel();
  if (waking.due || shooting) feedback::setTurn(-1);
  waking.due = shooting = false;
  turningScan.clear();
  free(barcodeSide.jpeg);
  barcodeSide = {};
}

static void startTurning(const std::string &scan, PhotoCountdown::Why why = PhotoCountdown::Why::Asked) {
  turningScan = scan;
  alreadyAsked = true;
#ifdef CAMERA_READER
  turning.start(nowMs(), hasDistance, why);
#else
  turning.start(nowMs(), sensorWorking, why);
#endif
  feedback::show(Event::TurnAround);
}

static void continueTurning() {
  PhotoCountdown::Step step = PhotoCountdown::Step::Lighting;
  if (!shooting) {
    step = turning.update(nowMs());
    if (step == PhotoCountdown::Step::TakePhoto && camera::awake()) {
      shooting = true;
      shootingSince = nowMs();
      camera::focusForPhoto();
      step = PhotoCountdown::Step::Lighting;
    }
  } else if (camera::settled() || !camera::awake() || nowMs() - shootingSince >= FOCUS_WITHIN_MS) {
    step = PhotoCountdown::Step::TakePhoto;
  }
  if (step == PhotoCountdown::Step::TakePhoto) {
    const camera::Photo photo = camera::take();
    feedback::show(photo.jpeg ? Event::PhotoTaken : Event::NeedsYou);
    if (!turningScan.empty()) {
      uploader::sendPhoto(turningScan, photo);
    } else if (!photo.jpeg && !barcodeSide.jpeg) {
      Serial.println("No photo: the camera didn't give one.");
    } else {
      Serial.println("Photo taken.");
      // The uploader frees both. Without a photo of the front, the other one takes its place.
      photoOnlyScan = photo.jpeg ? uploader::submit("", photo, "", barcodeSide) : uploader::submit("", barcodeSide, "");
      barcodeSide = {};
    }
    stopTurning();
  } else if (step == PhotoCountdown::Step::GaveUp) {
    if (turningScan.empty() && barcodeSide.jpeg && photoStart != ScanGate::PhotoStart::Hold) {
      Serial.println("No photo of the front: the item went away. Sending the picture of its barcode.");
      uploader::submit("", barcodeSide, "");
      barcodeSide = {};  // the uploader frees it
    } else if (turningScan.empty()) {
      Serial.println("Called off: nothing was held up at the end of the countdown.");
    } else {
      feedback::show(Event::NeedsYou);
    }
    stopTurning();
  }
  feedback::setTurn(shooting ? 0 : turning.lightsLeft(nowMs(), LIGHT_COUNT));
}

static void onCode(const std::string &raw) {
  const std::string gtin = parseBarcode(raw);
  if (!gtin.empty() && gate.itemPresent()) lastReadAt = nowMs();
  switch (gate.onCode(nowMs(), gtin)) {
    case ScanGate::Read::Accepted: {
      // Beep before the network, so the user can let go straight away.
      if (counting() && turningScan.empty()) Serial.println("Called off: a barcode was read.");
      stopTurning();
      alreadyAsked = false;
      feedback::show(Event::CodeRead);
      feedback::update();
      lastScan = uploader::submit(gtin, {}, photoOnlyScan);
      if (lastScan.empty()) feedback::show(Event::Failed);
      lastCode = gtin;
      lastResult = lastScan.empty() ? "Too many waiting" : "Sending...";
      photoOnlyScan.clear();
      break;
    }
    case ScanGate::Read::Repeat: feedback::show(Event::Repeat); break;
    case ScanGate::Read::StillShowing:
    case ScanGate::Read::Dropped: break;
  }
}

// For an item with no barcode that can be read. This side is photographed now, for a second try at
// the barcode, and the front once it has been turned to the camera. After a shake there is only the
// second one, because the first would be a blur.
static void startPhoto(const char *reason, PhotoCountdown::Why why = PhotoCountdown::Why::Asked) {
  if (counting() || waking.due) return;
  Serial.printf("Countdown to a photo: %s.\n", reason);
  alreadyAsked = true;
  if (why == PhotoCountdown::Why::Shaken) {
    startTurning("", why);  // the camera wakes up during the countdown
  } else {
    waking = {true, why, nowMs()};
    feedback::setTurn(0);  // white at once, to show that the press was noticed: hold still
  }
}

static void continueWaking() {
  if (!waking.due || (camera::ready() && !camera::settled() && nowMs() - waking.since < WAKE_WITHIN_MS)) return;
  const PhotoCountdown::Why why = waking.why;
  waking.due = false;
  {
    barcodeSide = camera::take();
    if (!barcodeSide.jpeg) {
      Serial.println(cameraPower.resting() ? "Called off: the camera is resting, because it has been on a lot."
                                           : "Called off: the camera didn't give a picture.");
      feedback::setTurn(-1);
      feedback::show(Event::Failed);
      return;
    }
  }
  startTurning("", why);
}

static void onDistance(int mm) {
  lastMm = mm;
  camera::setDistance(mm);
  gate.onDistance(nowMs(), mm);
  turning.onDistance(nowMs(), mm);
  if (shakes.update(nowMs(), mm)) shaken = true;
}

static void watchButtons() {
  static ButtonPress boot(HOLD_FOR_SETUP_MS), photo(HOLD_FOR_RESTART_MS);
  const auto pressed = boot.update(nowMs(), digitalRead(PIN_BOOT_BUTTON) == LOW);
  if (pressed == ButtonPress::Press::Long) saved::restartIntoSetup("");
  // Nothing may be connected here, which looks like a button that is never pressed.
  const bool wasDown = photo.down();
  const auto pressedPhoto = photo.update(nowMs(), digitalRead(PIN_PHOTO_BUTTON) == LOW);
  if (photo.down() && !wasDown) Serial.println("Photo button pressed.");
  static bool warned = false;
  if (!photo.ready() && !warned && nowMs() > 5000) {
    warned = true;
    Serial.println("The photo button looks pressed all the time, so it's ignored. Check its wires, or give it a quarter turn.");
  }
  if (pressedPhoto == ButtonPress::Press::Long) ESP.restart();
  const bool letGo = pressedPhoto == ButtonPress::Press::Short;
  if (letGo && photo.heldFor() >= HOLD_FOR_SETUP_MS) saved::restartIntoSetup("");
  if (photo.down() || letGo || pressed == ButtonPress::Press::Short) screen::wake();
  if (letGo || pressed == ButtonPress::Press::Short) startPhoto("the button was pressed");
}

void setup() {
  Serial.begin(115200);
  firmware_version::print();
  pinMode(PIN_BOOT_BUTTON, INPUT_PULLUP);
  pinMode(PIN_PHOTO_BUTTON, INPUT_PULLUP);
  feedback::begin();
  screen::begin();

  std::string problem;
  const bool asked = saved::takeSetupRequest(problem);
  const saved::Config config = saved::load();
  if (asked || config.ssid.empty() || config.token.empty()) {
    setup_portal::run(problem);
  }

#ifdef CAMERA_READER
  sensorWorking = camera::begin() && camera_reader::begin();
  if (!sensorWorking) log_e("The camera isn't working. Only a scanner module can read barcodes, and there are no photos.");
  scanner::begin();
  hasDistance = distance::begin();
  Serial.println(hasDistance ? "Distance sensor found. Only items held close count."
                             : "No distance sensor. Any barcode in view counts.");
#else
  scanner::begin();
  sensorWorking = distance::begin();
  if (!sensorWorking) log_e("Distance sensor not found, so no scans will be accepted. Check its wiring.");
  if (!camera::begin()) log_e("Camera not found. Scans still work, without photos.");
#endif
  uploader::begin();
}

void loop() {
  const char key = firmware_version::answerMonitor();
  camera::answerMonitor(key);
  scanner::answerMonitor(key);
  watchButtons();

#ifdef CAMERA_READER
  std::string raw;
  const std::string fromModule = scanner::read(raw) ? parseBarcode(raw) : "";
  if (!fromModule.empty()) cameraReads.trust(nowMs(), fromModule, true);
  camera_reader::Read read;
  const bool trusted = sensorWorking && camera_reader::next(read) && readers.cameraCounts(nowMs(), read.gtin) &&
                       cameraReads.trust(nowMs(), read.gtin, read.sure);
  if (trusted) cameraPower.cameraRead(nowMs());
  int mm = cameraReads.distance(nowMs());
  if (!hasDistance || distance::read(mm)) {
    if (hasDistance) {
      onDistance(mm);
    } else {
      gate.onDistance(nowMs(), mm);
    }
  }
  static ReadTimer timer;
  if (hasDistance) timer.update(gate.itemPresent());
  if (!gate.itemPresent()) readers.nothingClose();
  if (!fromModule.empty() && gate.itemPresent()) {
    // It repeats itself for as long as the item is there.
    if (readers.isNew(fromModule)) Serial.printf("Read %s (scanner module)\n", fromModule.c_str());
    timer.report();
    readers.moduleRead(nowMs(), fromModule);
    onCode(fromModule);
  } else if (trusted) {
    Serial.printf("Read %s (camera)\n", read.gtin);
    timer.report();
    onCode(read.gtin);
  }
  // The scanner module can turn up, or go quiet, at any time.
  static uint32_t waiting = 0;
  if (photoWait() != waiting) {
    waiting = photoWait();
    configureGate();
  }
#else
  int mm;
  if (sensorWorking && distance::read(mm)) onDistance(mm);
  gate.tick(nowMs());

  std::string raw;
  if (scanner::read(raw)) onCode(raw);
#endif

  // The front of a package has no barcode either, so don't ask twice about the same item.
  if (!counting() && !waking.due && !gate.itemPresent()) alreadyAsked = false;
  if (!gate.itemPresent()) photoOnlyScan.clear();  // the next barcode belongs to another item
  static bool leftThere = false;
  if (gate.leftThere(nowMs()) != leftThere) {
    leftThere = !leftThere;
    if (leftThere) Serial.printf("Ignoring something that only moved %d mm in 2 s, like a lid.\n", gate.hand().movement(nowMs()));
  }
  if (gate.photoDue(nowMs()) && !alreadyAsked) {
    const bool held = photoStart == ScanGate::PhotoStart::Hold;
    Serial.printf("Something was close with no barcode read. It moved %d mm in 2 s.\n", gate.hand().movement(nowMs()));
    startPhoto(held ? "held up in a hand" : "automatic", held ? PhotoCountdown::Why::Held : PhotoCountdown::Why::Asked);
  }
  if (shaken) {
    shaken = false;
    const bool justRead = lastReadAt && nowMs() - lastReadAt < NO_SHAKES_AFTER_READ_MS;
    if (photoStart == ScanGate::PhotoStart::Shake && !justRead) startPhoto("shaken three times", PhotoCountdown::Why::Shaken);
  }
  continueWaking();
  if (counting()) continueTurning();

  CameraPower::Scene scene;
#ifdef CAMERA_READER
  scene = {hasDistance, gate.itemPresent(), gate.leftThere(nowMs()), scanner::connected(), readers.moduleHasRead()};
#else
  scene.module = true;  // it does all the reading
#endif
  camera::setAwake(cameraPower.update(nowMs(), scene, waking.due || counting() || camera::testing()));

  uploader::Settings settings;
  if (uploader::newSettings(settings)) {
#ifdef CAMERA_READER
    gateSettings = settings.gate;
    configureGate();
#else
    gate.configure(settings.gate);
#endif
    photoStart = settings.gate.photoStart;
    feedback::setSound(settings.sound);
    turning.configure(settings.turnMs);
  }
  uploader::Result result;
  if (uploader::nextResult(result)) {
    lastResult = result.wantsPhoto ? "unknown item" : nameOf(result.event);
#ifdef CAMERA_READER
    Serial.printf("Site: %s%s\n", nameOf(result.event), result.wantsPhoto ? ", and it wants a photo of the front" : "");
#endif
    if (result.wantsPhoto && camera::ready() && !counting() && !waking.due && lastScan == result.scanId) {
      startTurning(result.scanId);
    } else {
      feedback::show(result.event);
    }
  }

#ifdef CAMERA_READER
  const bool canRead = sensorWorking || scanner::connected();
#else
  const bool canRead = sensorWorking;
#endif
  feedback::setBase(!canRead || uploader::refused() ? feedback::Base::Broken
                    : camera::testing() || (gate.itemPresent() && !gate.leftThere(nowMs())) ? feedback::Base::ItemSeen
                    : WiFi.status() != WL_CONNECTED       ? feedback::Base::Connecting
                                                          : feedback::Base::Ready);
#ifdef CAMERA_READER
  showProgress(gate, nowMs(), false);
#endif
#ifdef CAMERA_READER
  const bool distanceWorks = hasDistance;
#else
  const bool distanceWorks = sensorWorking;
#endif
  if (gate.itemPresent() || counting() || waking.due || camera::testing()) screen::wake();
  if (screen::wantsText()) {
    const char *state = uploader::refused()                ? "Removed from site"
                        : !canRead                         ? "Can't read barcodes"
                        : camera::testing()                ? "Focus test"
                        : shooting || waking.due           ? "Photo: hold still"
                        : counting()                       ? "Turn the front here"
                        : gate.leftThere(nowMs())          ? "Ignoring: not moving"
                        : gate.itemPresent()               ? "Something is close"
                                                           : "Ready";
    ScreenInfo info = screenInfo(state, distanceWorks, lastMm, cameraPower);
    info.code = lastCode;
    info.result = lastResult;
    info.waiting = uploader::waiting();
    screen::show(info.lines(nowMs()));
  }
  screen::update();
  feedback::update();
  // All lights sleep and wake together. Without a distance sensor nothing could wake the module, so
  // then it never rests.
  scanner::setAwake(!feedback::asleep() || !distanceWorks);
  delay(1);
}

#endif
