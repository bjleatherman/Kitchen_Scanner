#include "feedback.h"

#include <Adafruit_NeoPixel.h>
#include <Arduino.h>

#include "config.h"

namespace feedback {
namespace {

struct Tone {
  uint16_t hz;  // 0 is a gap
  uint16_t ms;
};

Adafruit_NeoPixel lights(LIGHT_COUNT, PIN_LIGHTS, (LIGHTS_HAVE_WHITE ? NEO_GRBW : NEO_GRB) + NEO_KHZ800);
bool soundOn = true;
Base base = Base::Connecting;
uint32_t shown = 0xFFFFFFFF;
uint32_t eventColor = 0;
uint32_t eventStart = 0, eventLength = 0;
#ifdef CAMERA_READER
constexpr uint32_t BLINK_MS = 70;
int countdown = 0;
bool blinking = false;
uint32_t blinkStart = 0;
#endif
uint32_t idleSince = 0;
int turn = -1;
bool trouble = false;  // the last event was bad news

Tone tones[5];  // the longest tune below
int toneCount = 0, toneAt = 0;
uint32_t toneStart = 0;

constexpr uint32_t rgb(uint8_t r, uint8_t g, uint8_t b) {
  return (uint32_t(r) << 16) | (uint32_t(g) << 8) | b;
}

void light(uint32_t color, uint32_t ms) {
  eventColor = color;
  eventStart = millis();
  eventLength = ms;
}

void play(std::initializer_list<Tone> list) {
  if (!soundOn) return;
  toneCount = 0;
  for (const Tone &t : list) tones[toneCount++] = t;
  toneAt = 0;
  toneStart = millis();
  ledcWriteTone(PIN_BUZZER, tones[0].hz);
}

uint32_t baseColor() {
  switch (base) {
    case Base::Connecting: return rgb(10, 0, 14);
    case Base::Setup: return millis() / 500 % 2 ? rgb(0, 20, 60) : 0;
    case Base::Ready: return millis() - idleSince < IDLE_LIGHTS_MS ? rgb(6, 6, 6) : 0;
#ifdef CAMERA_READER
    case Base::ItemSeen: return LIGHTS_HAVE_WHITE ? 120u << 24 : rgb(90, 90, 90);  // lights up the barcode
#else
    case Base::ItemSeen: return rgb(0, 0, 60);
#endif
    case Base::Broken: return millis() / 500 % 2 ? rgb(60, 0, 0) : 0;
  }
  return 0;
}

}  // namespace

bool asleep() { return base == Base::Ready && !eventLength && turn < 0 && millis() - idleSince >= IDLE_LIGHTS_MS; }

void begin() {
  lights.begin();
  lights.clear();
  lights.show();
  ledcAttach(PIN_BUZZER, 2000, 10);
  ledcWriteTone(PIN_BUZZER, 0);
#ifdef CAMERA_READER
  pinMode(PIN_BOARD_LED, OUTPUT);
  digitalWrite(PIN_BOARD_LED, HIGH);
#endif
}

#ifdef CAMERA_READER
void setCountdown(int lights) { countdown = lights; }

void pictureTaken(bool tick) {
  blinkStart = millis();
  blinking = true;
  if (tick && toneAt >= toneCount) play({{4000, 8}});
}
#endif

void setTurn(int lightsLeft) {
  // A tick as each light goes out, unless a beep is still playing.
  if (lightsLeft >= 0 && turn >= 0 && lightsLeft < turn && toneAt >= toneCount) play({{3000, 12}});
  turn = lightsLeft;
}

void setSound(bool on) { soundOn = on; }
void setBase(Base next) { base = next; }

void show(Event event) {
  trouble = event == Event::NeedsYou || event == Event::Saved || event == Event::Failed || event == Event::TurnAround;
  switch (event) {
    case Event::CodeRead:
      light(rgb(0, 90, 0), 150);
      play({{4000, 80}});
      break;
#ifdef CAMERA_READER
    case Event::PhotoTaken:
      light(rgb(0, 30, 160), 500);
      play({{3000, 20}, {0, 60}, {2000, 20}});
      break;
#else
    case Event::PhotoTaken: light(rgb(0, 40, 90), 150); break;
#endif
    case Event::Added:
      light(rgb(0, 70, 0), 2000);
      play({{2093, 90}, {2637, 90}, {3136, 90}, {4186, 200}});
      break;
    case Event::Repeat: light(rgb(70, 70, 70), 200); break;
    case Event::NeedsYou:
      light(rgb(90, 45, 0), 2500);
      play({{2637, 180}, {0, 30}, {2093, 320}});
      break;
    case Event::Saved:
      light(rgb(50, 0, 70), 2000);
      play({{2093, 150}});
      break;
    case Event::TurnAround:
      light(rgb(90, 45, 0), 600);
      play({{2637, 180}, {0, 30}, {2093, 250}, {0, 60}, {3136, 200}});
      break;
    case Event::Failed:
      light(rgb(100, 0, 0), 3000);
      play({{1000, 180}, {0, 40}, {800, 180}, {0, 40}, {600, 500}});
      break;
  }
}

void update() {
  const uint32_t now = millis();
  if (toneAt < toneCount && now - toneStart >= tones[toneAt].ms) {
    toneAt++;
    toneStart = now;
    ledcWriteTone(PIN_BUZZER, toneAt < toneCount ? tones[toneAt].hz : 0);
  }
  if (eventLength && now - eventStart >= eventLength) eventLength = 0;
#ifdef CAMERA_READER
  // For a bare board: steady for good news, blinking fast for bad news, and
  // blinking slowly in setup mode or when the camera is missing.
  const bool attention = base == Base::Setup || base == Base::Broken;
  const bool lit = eventLength ? !(trouble && now / 120 % 2) : attention && now / 500 % 2;
  digitalWrite(PIN_BOARD_LED, lit ? LOW : HIGH);
#endif
  if (eventLength || base != Base::Ready || turn >= 0) idleSince = now;
  if (turn >= 0) {
    const uint32_t key = 0xFD000000 | uint32_t(turn);  // no color looks like this
    if (key != shown) {
      shown = key;
      const uint32_t white = LIGHTS_HAVE_WHITE ? 160u << 24 : rgb(120, 120, 120);
      for (int i = 0; i < LIGHT_COUNT; i++) lights.setPixelColor(i, turn == 0 ? white : i < turn ? rgb(90, 45, 0) : 0);
      lights.show();
    }
    return;
  }
  const uint32_t color = eventLength ? eventColor : baseColor();
#ifdef CAMERA_READER
  if (blinking && now - blinkStart >= BLINK_MS) blinking = false;
  if (!eventLength && base == Base::ItemSeen) {
    // Blue goes on top of the white, so the barcode stays lit.
    const uint32_t blue = LIGHTS_HAVE_WHITE ? color | rgb(0, 0, 120) : rgb(20, 20, 160);
    const uint32_t key = 0xFE000000 | uint32_t(blinking) << 8 | uint32_t(countdown);  // no color looks like this
    if (key != shown) {
      shown = key;
      for (int i = 0; i < LIGHT_COUNT; i++) lights.setPixelColor(i, blinking ? 0 : i < countdown ? blue : color);
      lights.show();
    }
    return;
  }
#endif
  if (color != shown) {
    shown = color;
    lights.fill(color);
    lights.show();
  }
}

}  // namespace feedback
