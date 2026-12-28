// Runs on a computer, not the board: `make test`
#include <cstdio>
#include <fstream>

#include "barcode.h"
#include "scan_gate.h"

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
  CHECK(!b.gate.photoDue(b.now));
  b.hold(80, 1200);
  CHECK(b.gate.photoDue(b.now));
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

int main(int argc, char **argv) {
  testBarcodes(argc > 1 ? argv[1] : "../shared/barcode-vectors.tsv");
  testDropsReadsWithNoItem();
  testObjectThatIsAlwaysThereNeverCounts();
  testCooldownRestartsWhileInView();
  testDifferentCodeIsAcceptedAtOnce();
  testPhoto();
  testFlickerAndLostSensor();
  testRemembersOnlyRecentCodes();
  std::printf("%d checks, %d failed\n", checks, failures);
  return failures ? 1 : 0;
}
