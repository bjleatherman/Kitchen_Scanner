// Runs on a computer, not the board: `make test`
#include <cstdio>
#include <fstream>
#include <vector>

#include "barcode.h"
#include "camera_reads.h"
#include "photo_countdown.h"
#include "scan_gate.h"
#include "setup_code.h"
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

static void testPhoto() {
  Bench b;
  b.clear();
  b.hold(80, 1000);
  CHECK(b.gate.photoProgress(b.now) > 0 && b.gate.photoProgress(b.now) < 100);
  CHECK(!b.gate.photoDue(b.now));
  b.hold(80, 1200);
  CHECK(b.gate.photoDue(b.now));
  CHECK(b.gate.photoProgress(b.now) == -1);  // taken
  CHECK(!b.gate.photoDue(b.now));
  CHECK(b.read("A") == Read::Accepted);  // read late, after the photo

  b.clear();
  b.hold(80, 100);
  b.read("B");
  b.hold(80, 5000);
  CHECK(!b.gate.photoDue(b.now));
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

int main(int argc, char **argv) {
  testBarcodes(argc > 1 ? argv[1] : "../shared/barcode-vectors.tsv");
  testDropsReadsWithNoItem();
  testObjectThatIsAlwaysThereNeverCounts();
  testCooldownRestartsWhileInView();
  testDifferentCodeIsAcceptedAtOnce();
  testPhoto();
  testFlickerAndLostSensor();
  testRemembersOnlyRecentCodes();
  testCameraReads();
  testPhotoCountdown();
  testWifiHelp();
  testSetupCode();
  std::printf("%d checks, %d failed\n", checks, failures);
  return failures ? 1 : 0;
}
