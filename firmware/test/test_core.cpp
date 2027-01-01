// Runs on a computer, not the board: `make test`
#include <cmath>
#include <cstdio>
#include <fstream>
#include <random>
#include <string>
#include <vector>

#include "barcode.h"
#include "button_press.h"
#include "camera_power.h"
#include "camera_reads.h"
#include "lens_curve.h"
#include "module_text.h"
#include "photo_countdown.h"
#include "scan_gate.h"
#include "screen_text.h"
#include "setup_code.h"
#include "shake_check.h"
#include "two_readers.h"
#include "wifi_help.h"

static int checks = 0, failures = 0;

#define CHECK(ok)                                             \
  do {                                                        \
    checks++;                                                 \
    if (!(ok)) {                                              \
      failures++;                                             \
      std::printf("FAILED %s:%d  %s\n", __FILE__, __LINE__, #ok); \
    }                                                         \
  } while (0)

using Read = ScanGate::Read;

// Drives the gate like the real loop does, with a distance reading every 50 ms.
struct Bench {
  ScanGate gate;
  uint64_t now = 100000;

  void hold(int mm, uint64_t forMs) {
    for (uint64_t end = now + forMs; now < end; now += 50) {
      gate.onDistance(now, mm);
      gate.tick(now);
    }
  }
  void clear(uint64_t forMs = 300) { hold(ScanGate::NOTHING, forMs); }
  Read read(const char *code) { return gate.onCode(now, code); }
};

static void testBarcodes(const char *path) {
  std::ifstream file(path);
  CHECK(file.good());
  int cases = 0;
  for (std::string line; std::getline(file, line);) {
    if (line.empty() || line[0] == '#') continue;
    const size_t tab = line.find('\t');
    const std::string raw = line.substr(0, tab), want = line.substr(tab + 1);
    const std::string got = parseBarcode(raw);
    checks++;
    cases++;
    if ((got.empty() ? "-" : got) != want) {
      failures++;
      std::printf("FAILED %s: wanted %s, got %s\n", raw.c_str(), want.c_str(), got.c_str());
    }
  }
  CHECK(cases > 15);
  CHECK(parseBarcode("011110417008\r\n") == "0011110417008");
}

static void testDropsReadsWithNoItem() {
  Bench b;
  CHECK(b.read("A") == Read::Dropped);
  b.clear();
  CHECK(b.read("A") == Read::Dropped);
  b.hold(200, 500);  // too far away
  CHECK(b.read("A") == Read::Dropped);
}

static void testObjectThatIsAlwaysThereNeverCounts() {
  Bench b;
  b.hold(80, 5000);
  CHECK(b.read("A") == Read::Dropped);
  CHECK(!b.gate.photoDue(b.now));
}

static void testCooldownRestartsWhileInView() {
  Bench b;
  b.clear();
  b.hold(80, 100);
  CHECK(b.read("A") == Read::Accepted);
  b.hold(80, 15000);  // held far longer than the cooldown
  CHECK(b.read("A") == Read::StillShowing);
  b.clear(5000);
  b.hold(80, 100);
  CHECK(b.read("A") == Read::Repeat);
  CHECK(b.read("A") == Read::StillShowing);
  b.clear(11000);
  b.hold(80, 100);
  CHECK(b.read("A") == Read::Accepted);
}

static void testDifferentCodeIsAcceptedAtOnce() {
  Bench b;
  b.clear();
  b.hold(80, 100);
  CHECK(b.read("A") == Read::Accepted);
  CHECK(b.read("B") == Read::Accepted);
  CHECK(b.read("A") == Read::StillShowing);
}

// A hand holding something up: never quite still.
static int inHand(uint64_t t, int around) {
  return around + std::lround(5 * std::sin(t / 390.0) + 3 * std::sin(t / 170.0));
}

static void testPhoto() {
  Bench b;
  const auto holdInHand = [&](uint64_t forMs) {
    for (const uint64_t end = b.now + forMs; b.now < end;) b.hold(inHand(b.now, 80), 50);
  };
  ScanGate::Config config;
  for (const auto start : {ScanGate::PhotoStart::ButtonOnly, ScanGate::PhotoStart::Shake}) {
    config.photoStart = start;
    b.gate.configure(config);
    b.clear();
    holdInHand(8000);
    CHECK(!b.gate.photoDue(b.now) && b.gate.photoProgress(b.now) == -1);
  }

  b.gate = ScanGate();  // Automatic: anything close, as still as it likes
  b.clear();
  b.hold(80, 1000);
  CHECK(b.gate.photoProgress(b.now) > 0 && b.gate.photoProgress(b.now) < 100);
  CHECK(!b.gate.photoDue(b.now));
  b.hold(80, 1200);
  CHECK(b.gate.photoDue(b.now));
  CHECK(!b.gate.photoDue(b.now));

  config.photoStart = ScanGate::PhotoStart::Hold;
  b.gate.configure(config);
  b.clear();
  holdInHand(1500);
  CHECK(b.gate.photoProgress(b.now) > 0 && b.gate.photoProgress(b.now) < 100);
  CHECK(!b.gate.photoDue(b.now));
  holdInHand(1700);
  CHECK(b.gate.photoDue(b.now));
  CHECK(b.gate.photoProgress(b.now) == -1);  // taken
  CHECK(!b.gate.photoDue(b.now));
  CHECK(b.read("A") == Read::Accepted);  // read late, after the photo

  b.clear();
  holdInHand(100);
  b.read("B");
  holdInHand(5000);
  CHECK(!b.gate.photoDue(b.now));
}

static void testButton() {
  using Press = ButtonPress::Press;
  ButtonPress button(3000);
  CHECK(button.update(0, false) == Press::None);
  CHECK(button.update(100, true) == Press::None && button.update(110, false) == Press::None);  // a bounce
  CHECK(button.update(200, true) == Press::None && button.update(400, false) == Press::Short);
  CHECK(button.heldFor() == 200);
  CHECK(button.update(410, false) == Press::None);
  CHECK(button.update(1000, true) == Press::None && button.update(4000, true) == Press::Long);
  CHECK(button.update(5000, true) == Press::None && button.update(5100, false) == Press::None);
}

static void testFlickerAndLostSensor() {
  Bench b;
  b.clear();
  b.hold(80, 100);
  b.hold(ScanGate::NOTHING, 100);  // one or two bad readings
  CHECK(b.gate.itemPresent());
  b.hold(150, 500);  // drifting out, still inside the leaving margin
  CHECK(b.gate.itemPresent());
  b.now += 1000;  // sensor goes quiet
  b.gate.tick(b.now);
  CHECK(!b.gate.itemPresent());
  b.hold(80, 500);  // must see a clear view again first
  CHECK(!b.gate.itemPresent());
}

static void testRemembersOnlyRecentCodes() {
  Bench b;
  b.clear();
  for (int i = 0; i < 40; i++) {
    b.hold(80, 100);
    CHECK(b.read(std::to_string(i).c_str()) == Read::Accepted);
    b.clear(200);
  }
}

// The camera build, looking every 400 ms, with no distance sensor.
static void testCameraReads() {
  CameraReads camera;
  ScanGate gate;
  uint64_t now = 0;
  const std::string milk = "0011110417008", soap = "0012345678905";
  std::vector<ScanGate::Read> got;
  auto look = [&](int times, const std::string &gtin, bool sure = false) {
    got.clear();
    for (int i = 0; i < times * 40; i++, now += 10) {
      const bool trusted = i % 40 == 0 && !gtin.empty() && camera.trust(now, gtin, sure);
      gate.onDistance(now, camera.distance(now));
      if (trusted) got.push_back(gate.onCode(now, gtin));
    }
  };
  using R = ScanGate::Read;
  look(5, "");
  look(1, milk);
  CHECK(got.empty());  // one blurry read is not enough
  look(3, milk);
  CHECK((got == std::vector<R>{R::Accepted, R::StillShowing, R::StillShowing}));
  look(3, "");  // a few pictures where it did not read
  look(1, milk);
  CHECK((got == std::vector<R>{R::StillShowing}));
  look(1, soap, true);  // a square code counts at once
  CHECK((got == std::vector<R>{R::Accepted}));
  look(10, "");
  look(2, milk);
  CHECK((got == std::vector<R>{R::Repeat}));
  look(40, "");
  look(2, milk);
  CHECK((got == std::vector<R>{R::Accepted}));
}

// Runs a countdown with a distance reading every 50 ms, until it ends or the script runs out.
struct Turn {
  PhotoCountdown countdown;
  uint64_t now = 5000, began = 5000;
  PhotoCountdown::Step ended = PhotoCountdown::Step::Idle;

  explicit Turn(bool hasDistance = true) { countdown.start(now, hasDistance); }
  Turn &hold(int mm, uint64_t forMs) {
    for (const uint64_t end = now + forMs; now < end && countdown.running(); now += 50) {
      countdown.onDistance(now, mm);
      const auto step = countdown.update(now);
      if (!countdown.running()) ended = step;
    }
    return *this;
  }
  uint64_t took() const { return now - began; }
};

static void testPhotoCountdown() {
  using Step = PhotoCountdown::Step;
  Turn still;  // never moved, so it might still show the barcode side: use all the time
  still.hold(80, 4000);
  CHECK(still.countdown.running());
  still.hold(80, 4000);
  CHECK(still.ended == Step::TakePhoto && still.took() >= 5500 && still.took() <= 5700);

  Turn turned;
  turned.hold(80, 600).hold(ScanGate::NOTHING, 400).hold(150, 6000);
  CHECK(turned.ended == Step::TakePhoto && turned.took() >= 2500 && turned.took() < 3000);

  Turn wobbling;  // moving all the time: no early photo
  for (int i = 0; i < 40; i++) wobbling.hold(i % 2 ? 100 : 160, 200);
  CHECK(wobbling.ended == Step::TakePhoto && wobbling.took() >= 5500);

  Turn left;
  left.hold(80, 500).hold(ScanGate::NOTHING, 6000);
  CHECK(left.ended == Step::GaveUp && left.took() < 3300);
  Turn person;  // only the person, standing behind where the item was
  person.hold(80, 500).hold(700, 6000);
  CHECK(person.ended == Step::GaveUp);

  Turn late;  // out of view when time runs out, then back
  late.hold(80, 4000).hold(ScanGate::NOTHING, 1500);
  CHECK(late.countdown.running());
  late.hold(120, 3000);
  CHECK(late.ended == Step::TakePhoto && late.took() >= 6900);

  Turn noSensor(false);
  noSensor.hold(ScanGate::NOTHING, 5000);
  CHECK(noSensor.countdown.running());
  noSensor.hold(ScanGate::NOTHING, 1000);
  CHECK(noSensor.ended == Step::TakePhoto);

  PhotoCountdown lights;
  CHECK(lights.lightsLeft(0, 8) == -1);
  lights.start(1000, true);
  CHECK(lights.lightsLeft(1000, 8) == 8);
  CHECK(lights.lightsLeft(3600, 8) == 4);
  CHECK(lights.lightsLeft(5990, 8) == 1);
  lights.cancel();
  CHECK(!lights.running() && lights.update(9000) == Step::Idle);
}

// What happens at the can, in each mode. `scene` gives the distance to the nearest thing at each
// moment. The movements are made up, not measured.
using Start = ScanGate::PhotoStart;
enum class Outcome { Nothing, BeepOnly, Photo };
template <typename Scene>
static Outcome atTheCan(Scene scene, Start start, uint32_t photoAfterMs, unsigned seed, uint64_t forMs = 30000) {
  ScanGate gate;
  ScanGate::Config config;
  config.photoStart = start;
  config.photoAfterMs = photoAfterMs;
  gate.configure(config);
  PhotoCountdown countdown;
  ShakeCheck shakes;
  using Why = PhotoCountdown::Why;
  std::mt19937 random(seed);
  std::normal_distribution<float> noise(0, 2);  // a guess at how much the sensor's readings wander
  bool beeped = false, asked = false;
  const auto begin = [&](uint64_t now, Why why) {
    if (countdown.running()) return;
    beeped = asked = true;
    countdown.start(now, true, why);
  };
  for (uint64_t t = 0; t < forMs; t += 33) {
    const uint64_t now = 100000 + t;
    int mm = t < 1000 ? ScanGate::NOTHING : scene(t - 1000);
    if (mm >= 0) mm = std::max(0L, std::lround(mm + noise(random)));
    gate.onDistance(now, mm);
    gate.tick(now);
    countdown.onDistance(now, mm);
    const bool shaken = shakes.update(now, mm);
    if (!countdown.running() && !gate.itemPresent()) asked = false;
    if (gate.photoDue(now) && !asked) begin(now, start == Start::Hold ? Why::Held : Why::Asked);
    if (shaken && start == Start::Shake) begin(now, Why::Shaken);
    if (countdown.running() && countdown.update(now) == PhotoCountdown::Step::TakePhoto) return Outcome::Photo;
  }
  return beeped ? Outcome::BeepOnly : Outcome::Nothing;
}

static void testAtTheCan() {
  constexpr int NOTHING = ScanGate::NOTHING;
  constexpr int RUNS = 200;
  std::printf("%-46s%s\n", "Of 200 simulated runs: countdowns, photos", "  automatic      shake       hold");
  // Runs a scene many times in each mode, with different noise, and with both the shortest wait and
  // the camera builds'. The limits are for photos: at least this many when wanted, or at most.
  struct Limit { int least, most; };
  constexpr Limit ANY{0, RUNS}, NONE{0, 0}, ALL{RUNS, RUNS};
  constexpr Limit FEW{0, RUNS / 10}, MOST{RUNS * 9 / 10, RUNS};  // only partly solved
  const auto run = [&](const char *name, Limit shake, Limit hold, auto scene) {
    std::printf("  %-44s", name);
    for (const Start start : {Start::Automatic, Start::Shake, Start::Hold}) {
      int beeps = 0, photos = 0;
      for (int i = 0; i < RUNS; i++) {
        const Outcome o = atTheCan([&](uint64_t t) { return scene(t, i); }, start, i % 2 ? 6000 : 1000, i);
        beeps += o != Outcome::Nothing;
        photos += o == Outcome::Photo;
      }
      std::printf("  %3d, %3d ", beeps, photos);
      const Limit limit = start == Start::Shake ? shake : start == Start::Hold ? hold : ANY;
      CHECK(photos >= limit.least && photos <= limit.most);
    }
    std::printf("\n");
  };

  // Meant to be photographed.
  run("held up", NONE, ALL, [&](uint64_t t, int i) { return t > 25000 ? NOTHING : inHand(t + i * 97, 70 + i % 30); });
  run("held up, then turned around", NONE, MOST, [&](uint64_t t, int i) {
    if (t > 7000 && t < 7600) return NOTHING;
    return inHand(t + i * 97, t < 7000 ? 80 : 130);
  });
  run("held up in front of an open lid", NONE, ALL, [&](uint64_t t, int i) {
    return t > 5000 && t < 22000 ? inHand(t + i * 97, 70) : 115;
  });
  run("shaken 3 to 4 times, then held up", ALL, ANY, [&](uint64_t t, int i) {
    const int once = 350 + i * 2;  // milliseconds for there and back
    const int wide = 30 + i % 30;
    if (t < 1000u + 3.6 * once && t >= 1000) return 100 - int(wide * std::cos((t - 1000) * 2 * M_PI / once));
    return inHand(t + i * 97, 90);
  });
  run("shaken in and out of view, then held up", ALL, ANY, [&](uint64_t t, int i) {
    const unsigned half = 200 + i;
    return t < 8 * half && (t / half) % 2 ? NOTHING : inHand(t + i * 97, 90);
  });

  // Not meant to be.
  run("tossed", NONE, NONE, [&](uint64_t t, int i) { return t < 100u + i ? 60 + int(t) / 5 : NOTHING; });
  run("lowered in slowly", NONE, NONE, [&](uint64_t t, int i) {
    const int takes = 1000 + i * 8;
    return int(t) < takes ? 40 + int(t) * 120 / takes : NOTHING;
  });
  run("several tossed in a row", NONE, NONE, [&](uint64_t t, int i) {
    return t % 1500 < 500u + i ? inHand(t, 80) : NOTHING;
  });
  run("lid opens, stays open, closes", NONE, NONE, [&](uint64_t t, int i) {
    if (t > 20000) return NOTHING;
    const int opensFor = 300 + i * 2;
    return 60 + i % 50 + (int(t) < opensFor ? (opensFor - int(t)) / 5 : 0);
  });
  run("motion lid opening and closing", NONE, NONE, [&](uint64_t t, int) { return t % 6000 < 5000 ? 90 : NOTHING; });
  run("swing lid settling in view", NONE, FEW, [&](uint64_t t, int i) {
    return 90 + int(std::lround(80 * std::exp(-double(t) / (400 + i * 4)) * std::sin(t / 150.0)));
  });
  run("swing lid settling out of view", NONE, NONE, [&](uint64_t t, int i) {
    return 260 + int(std::lround(200 * std::exp(-double(t) / (400 + i * 4)) * std::sin(t / 150.0)));
  });
  run("arm reaching in and out", NONE, NONE, [&](uint64_t t, int i) { return t < 2500u + i ? 60 + int(t / 60) : NOTHING; });
  run("arm in the can for 4 to 8 seconds", NONE, NONE, [&](uint64_t t, int i) {
    return t < 4000u + i * 20 ? inHand(t, 90) : NOTHING;
  });
  run("someone walking past", NONE, NONE, [&](uint64_t t, int) { return std::abs(int(t) - 1500) / 2 + 200; });
  run("thrown away after holding, person stays", NONE, NONE, [&](uint64_t t, int i) {
    return t < 7000 ? inHand(t + i * 97, 80) : inHand(t, 400);
  });
  run("wiping the can", NONE, NONE, [&](uint64_t t, int i) {
    return t < 15000 ? 85 + int(70 * std::sin(t / (100.0 + i))) : NOTHING;
  });
  run("trash piled up to the sensor", NONE, NONE, [&](uint64_t, int i) { return 40 + i % 80; });
  run("trash settling now and then", NONE, FEW, [&](uint64_t t, int i) { return 50 + int(t / 4000) * (3 + i % 25); });
  run("dark or shiny, seen only now and then", NONE, NONE, [&](uint64_t t, int i) {
    return (t / 33 + i) % 12 < 5 ? inHand(t, 80) : NOTHING;
  });
  // Not solved: hands busy close to the sensor for long enough look just like an item held up.
  run("tying the bag for 20 seconds", ANY, ANY, [&](uint64_t t, int i) {
    return t < 20000 ? 90 + int(20 * std::sin(t / (500.0 + i))) : NOTHING;
  });
}

static void testWifiHelp() {
  using namespace wifi_help;
  CHECK(fromReason(15) == Trouble::Password && fromReason(202) == Trouble::Password);
  CHECK(fromReason(201) == Trouble::NotFound);
  CHECK(fromReason(211) == Trouble::Security);
  CHECK(fromReason(8) == Trouble::None);
  CHECK(fromReason(200) == Trouble::Weak);
  const std::vector<std::string> seen = {"Home", "Cafe ", "home-5G"};
  CHECK(bestName("Home", seen) == "Home");
  CHECK(bestName("home ", seen) == "Home");
  CHECK(bestName("Cafe", seen) == "Cafe ");
  CHECK(bestName("Hidden", seen) == "Hidden");
  CHECK(passwordProblem("short").find("has 5") != std::string::npos);
  CHECK(passwordProblem("").empty() && passwordProblem("12345678").empty());
  CHECK(explain(Trouble::Password, "Home", "secret12 ").find("space") != std::string::npos);
  CHECK(explain(Trouble::Password, "Home", "secret12").find("space") == std::string::npos);
}

static void testSetupCode() {
  SetupCode c;
  CHECK(parseSetupCode("KS1:ABCD-EFGH:My%20Home%3A%C3%A9:p%25ss%3Aword", c));
  CHECK(c.code == "ABCD-EFGH" && c.ssid == "My Home:\xC3\xA9" && c.password == "p%ss:word");
  CHECK(parseSetupCode("KS1:ABCDEFGH:Cafe:", c) && c.password.empty());
  for (const char *bad : {"", "KS1:", "KS1:ABCDEFGH", "KS1:ABCDEFGH:Home", "KS1::Home:x", "KS1:ABCDEFGH::x",
                          "KS1:ABCDEFGH:Home:x:y", "KS1:ABCDEFGH:Ho%2:x", "KS1:ABCDEFGH:Ho%zz:x", "KS1:ABCDEFGH:Ho%00:x",
                          "KS2:ABCDEFGH:Home:x", "https://example.com/01/00012345678905"}) {
    CHECK(!parseSetupCode(bad, c));
  }
  CHECK(c.ssid == "Cafe");  // a bad code changes nothing
  CHECK(!parseSetupCode("KS1:ABCDEFGH:" + std::string(33, 'a') + ":x", c));
}

static void testModuleText() {
  ModuleText module;
  std::string text;
  uint64_t now = 1000;
  const auto send = [&](const std::string &bytes) {
    bool whole = false;
    for (const char c : bytes) {
      module.add(++now, static_cast<uint8_t>(c));
      if (module.take(now, text)) whole = true;
    }
    return whole;
  };
  CHECK(send("036000291452\r") && text == "036000291452");
  CHECK(!send("\n"));  // the rest of the line ending
  // Some modules send no line ending. A pause ends the read.
  CHECK(!send("036000291452"));
  CHECK(!module.take(now + 5, text));
  CHECK(module.take(now + 40, text) && text == "036000291452");
  // An answer to a command isn't a read, even though 33 and 31 are the characters 3 and 1.
  now += 100;
  const std::string answer("\x02\x00\x00\x01\x00\x33\x31", 7);
  CHECK(!send(answer) && module.answered() && !module.answered());
  CHECK(!module.take(now + 40, text));
  CHECK(!send(answer) && send("96385074\r") && text == "96385074" && module.answered());
  // One that breaks off doesn't swallow the next read.
  CHECK(!send(answer.substr(0, 4)));
  module.take(now + 40, text);
  now += 40;
  CHECK(send("96385074\r") && text == "96385074" && !module.answered());
}

static void testTwoReaders() {
  TwoReaders readers;
  CHECK(readers.cameraCounts(1000, "A"));  // no module, or it can't read this one
  CHECK(readers.isNew("A"));
  readers.moduleRead(2000, "A");
  CHECK(!readers.isNew("A") && readers.isNew("B"));
  CHECK(!readers.cameraCounts(2500, "A"));
  CHECK(!readers.cameraCounts(9000, "B"));  // the module has already read this item
  readers.moduleRead(9000, "A");
  readers.nothingClose();
  CHECK(!readers.cameraCounts(10000, "A"));  // from a picture of the last item
  CHECK(readers.cameraCounts(10000, "B"));
  CHECK(readers.cameraCounts(15000, "A"));
}

// Runs for a while, and returns how long the camera was on.
static uint64_t runCamera(CameraPower &power, uint64_t &now, const CameraPower::Scene &scene, bool photo, uint64_t forMs) {
  uint64_t on = 0;
  for (const uint64_t end = now + forMs; now < end; now += 10) on += power.update(now, scene, photo) ? 10 : 0;
  return on;
}

static void testCameraPower() {
  CameraPower::Scene idle;
  idle.hasDistance = idle.module = true;
  CameraPower::Scene item = idle;
  item.present = true;
  uint64_t now = 1000;
  {
    CameraPower power;
    CHECK(runCamera(power, now, idle, false, 3600000) == 0);
    // The module reads it at once, so the camera never wakes.
    CHECK(runCamera(power, now, item, false, 300) == 0);
    item.moduleRead = true;
    CHECK(runCamera(power, now, item, false, 10000) == 0);
    runCamera(power, now, idle, false, 1000);
    // It can't read this one. The camera has one look at it, however long it stays.
    item.moduleRead = false;
    CHECK(runCamera(power, now, item, false, 500) == 0);
    const uint64_t on = runCamera(power, now, item, false, 3600000);
    CHECK(on >= 7900 && on <= 8100);
    // A photo wakes it, even so.
    CHECK(runCamera(power, now, item, true, 6000) == 6000);
    CHECK(runCamera(power, now, item, false, 6000) == 0);
  }
  {
    // A lid doesn't wake it.
    CameraPower power;
    CameraPower::Scene lid = item;
    lid.leftThere = true;
    CHECK(runCamera(power, now, lid, false, 60000) == 0);
    // Something that keeps coming and going can't keep it on for more than about a quarter of the time.
    uint64_t on = 0;
    for (int i = 0; i < 600; i++) {
      on += runCamera(power, now, item, false, 5000);
      on += runCamera(power, now, idle, false, 300);
    }
    CHECK(on < 600 * 5300 * .27);
    CHECK(power.resting());
  }
  {
    // A photo that never ends stops as well.
    CameraPower power;
    CHECK(runCamera(power, now, idle, true, 60000) <= 30010);
    CHECK(power.resting());
    runCamera(power, now, idle, false, 60000);
    CHECK(!power.resting() && power.update(now, idle, true));
  }
  {
    // The camera read it, so it stops soon after.
    CameraPower power;
    CameraPower::Scene alone = item;
    alone.module = false;
    CHECK(runCamera(power, now, alone, false, 1000) == 1000);  // no module to wait for
    power.cameraRead(now);
    const uint64_t on = runCamera(power, now, alone, false, 20000);
    CHECK(on >= 2400 && on <= 2600);
    // The next item gets a look of its own.
    alone.present = false;
    runCamera(power, now, alone, false, 500);
    alone.present = true;
    CHECK(runCamera(power, now, alone, false, 2000) == 2000);
  }
  {
    // With nothing else connected, it looks now and then.
    CameraPower power;
    const uint64_t on = runCamera(power, now, {}, false, 3600000);
    CHECK(on >= 3600000 * .22 && on <= 3600000 * .26);
  }
}

static void testLensCurve() {
  LensCurve curve;
  CHECK(curve.stepAt(50) == 255 && curve.stepAt(100) == 175 && curve.stepAt(1000) < 40);  // the guess
  curve.add(100, 140);
  CHECK(curve.stepAt(100) == 140 && curve.stepAt(200) < 90);
  // Two points from a lens with 20 + 10000 / mm give all the others.
  curve.add(250, 60);
  curve.add(105, 20 + 10000 / 105.f);  // takes the place of the first
  CHECK(curve.count == 2);
  for (const int mm : {50, 70, 150, 350}) CHECK(std::abs(curve.stepAt(mm) - (20 + 10000 / mm)) <= 1);
  for (const int mm : {40, 400, 600, 900}) curve.add(mm, 20 + 10000.f / mm);
  CHECK(curve.count == LensCurve::MOST);

  const int steps[] = {0, 40, 80, 120, 160};
  const unsigned long between[] = {10, 20, 90, 90, 20}, end[] = {90, 40, 20, 10, 10}, flat[] = {5, 5, 5, 5, 5};
  CHECK(std::abs(sharpestStep(steps, between, 5) - 100) < 1);
  CHECK(sharpestStep(steps, end, 5) == 0 && sharpestStep(steps, flat, 5) == 0);
}

void testScreenText() {
  ScreenInfo info;
  info.state = "Ready";
  auto lines = info.lines(0);
  CHECK(lines[0] == "Ready" && lines[1] == "No Wi-Fi" && lines[2] == "No distance sensor" && lines[5] == "No barcode yet");
  info = {"Something is close", true, -100, true, 1234, true, "resting", 255, 99999, "00012345678905", "needs you on the site", 0, "192.168.100.200", "a1075d3b+"};
  CHECK(info.lines(0)[7] == "Firmware a1075d3b+" && info.lines(4000)[7] == "192.168.100.200");
  for (const uint64_t now : {0, 4000}) {
    for (const auto &line : info.lines(now)) CHECK(line.size() <= ScreenText::COLUMNS);
  }
  info.waiting = 24;
  CHECK(info.lines(0)[7] == "24 waiting to send");

  ScreenText::Dots dots;
  ScreenText::draw({"", "A", std::string(100, '~'), "\xff"}, dots);
  CHECK(dots[0] == 0xFF && dots[128] == 0 && dots[129] == SMALL_FONT['A' - 32][0]);
  CHECK(dots[2 * 128 + 127] == 0 && dots[3 * 128 + 1] == SMALL_FONT['?' - 32][0] && dots[4 * 128 + 1] == 0);
}

int main(int argc, char **argv) {
  testBarcodes(argc > 1 ? argv[1] : "../shared/barcode-vectors.tsv");
  testDropsReadsWithNoItem();
  testObjectThatIsAlwaysThereNeverCounts();
  testCooldownRestartsWhileInView();
  testDifferentCodeIsAcceptedAtOnce();
  testPhoto();
  testButton();
  testFlickerAndLostSensor();
  testRemembersOnlyRecentCodes();
  testCameraReads();
  testModuleText();
  testTwoReaders();
  testCameraPower();
  testLensCurve();
  testScreenText();
  testPhotoCountdown();
  testAtTheCan();
  testWifiHelp();
  testSetupCode();
  std::printf("%d checks, %d failed\n", checks, failures);
  return failures ? 1 : 0;
}
