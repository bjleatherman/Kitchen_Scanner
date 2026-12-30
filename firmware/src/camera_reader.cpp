#ifdef CAMERA_READER
#include "camera_reader.h"

#include <Arduino.h>
#include <esp_camera.h>
#include <esp_jpeg_dec.h>

#include <atomic>
#include <exception>

#include "decode.h"

namespace camera_reader {
namespace {

constexpr int MAX_WIDTH = 1600, MAX_HEIGHT = 1200;
constexpr int HALF_SIZE = (MAX_WIDTH / 2) * (MAX_HEIGHT / 2);
constexpr int STRIP_BYTES = MAX_WIDTH * 16 * 2;  // the decoder hands over 8 or 16 rows at a time

uint8_t *gray, *half, *strip;
int width = 0, height = 0;
QueueHandle_t reads, setupCodes;
bool forSetup = false;
std::atomic<bool> running{false}, wanted{false};
std::atomic<uint32_t> taken{0}, pictures{0}, lastMs{0}, unpackMs{0}, stripesMs{0}, blurMs{0}, sharpness{0};

// Unpacks the camera's JPEG, keeping only the brightness.
bool unpack(uint8_t *jpeg, size_t size) {
  jpeg_dec_config_t config = DEFAULT_JPEG_DEC_CONFIG();
  config.output_type = JPEG_PIXEL_FORMAT_CbYCrY;
  config.block_enable = true;
  jpeg_dec_handle_t decoder = nullptr;
  if (jpeg_dec_open(&config, &decoder) != JPEG_ERR_OK) return false;

  jpeg_dec_io_t io = {};
  io.inbuf = jpeg;
  io.inbuf_len = size;
  jpeg_dec_header_info_t info = {};
  int blocks = 0, blockBytes = 0;
  bool ok = jpeg_dec_parse_header(decoder, &io, &info) == JPEG_ERR_OK && info.width <= MAX_WIDTH &&
            info.height <= MAX_HEIGHT && jpeg_dec_get_outbuf_len(decoder, &blockBytes) == JPEG_ERR_OK &&
            blockBytes <= STRIP_BYTES && jpeg_dec_get_process_count(decoder, &blocks) == JPEG_ERR_OK;
  io.outbuf = strip;
  size_t at = 0;
  const size_t total = size_t(info.width) * info.height;
  for (int i = 0; ok && i < blocks; i++) {
    ok = jpeg_dec_process(decoder, &io) == JPEG_ERR_OK;
    for (int b = 1; ok && b < io.out_size && at < total; b += 2) gray[at++] = strip[b];
  }
  jpeg_dec_close(decoder);
  if (!ok || at != total) return false;
  width = info.width;
  height = info.height;
  return true;
}

// How strongly neighbouring pixels differ, compared with the picture's overall contrast.
uint32_t measureSharpness() {
  int64_t sum = 0, squares = 0, steps = 0, n = 0;
  for (int y = height / 4; y < height * 3 / 4; y += 8) {
    const uint8_t *row = gray + y * width;
    for (int x = width / 4; x < width * 3 / 4; x += 2) {
      const int step = row[x + 2] - row[x];
      sum += row[x];
      squares += row[x] * row[x];
      steps += step * step;
      n++;
    }
  }
  const int64_t spread = n ? squares - sum * sum / n : 0;
  return spread > 0 ? steps * 1000 / spread : 0;
}

// The camera sets its brightness for the whole picture, so a bright room behind a package leaves
// the package dark. This nudges it until a white label in the middle comes out light gray.
void adjustBrightness() {
  const int light = decode::middleRange(gray, width, height).light;
  const int step = light < 140 ? 1 : light > 235 ? -1 : 0;
  sensor_t *sensor = esp_camera_sensor_get();
  // The camera refuses a level past its limit, and stays at the last one.
  if (step && sensor) sensor->set_ae_level(sensor, sensor->status.ae_level + step);
}

void halve() {
  const int w = width / 2, h = height / 2;
  for (int y = 0; y < h; y++) {
    const uint8_t *a = gray + 2 * y * width, *b = a + width;
    for (int x = 0; x < w; x++) half[y * w + x] = (a[2 * x] + a[2 * x + 1] + b[2 * x] + b[2 * x + 1]) / 4;
  }
}

decode::Read searchSharp(uint32_t turn) {
  const uint32_t start = millis();
  decode::Read read = decode::stripes(gray, width, height);
  if (read.gtin.empty()) read = decode::stripesInGrain(gray, width, height, false);
  if (read.gtin.empty()) read = decode::stripesInGrain(gray, width, height, true);
  stripesMs = millis() - start;
  if (!read.gtin.empty()) return read;
  // Searching the whole picture for square codes takes too much memory and time. Take turns
  // between its middle in full detail, for small codes, and all of it at half size.
  const int w = width / 2, h = height / 2;
  if (turn % 2) return decode::squares(gray + (h / 2) * width + w / 2, w, h, width);
  halve();
  return decode::squares(half, w, h, w);
}

// Keeps a hard picture from holding up the next one.
constexpr uint32_t BLUR_LIMIT_MS = 1500;
uint32_t blurStart = 0;
bool blurOver() { return millis() - blurStart > BLUR_LIMIT_MS; }

decode::Read search(uint32_t turn) {
  decode::Read read = searchSharp(turn);
  blurStart = millis();
  if (read.gtin.empty()) read = decode::stripesInBlur(gray, width, height, false, blurOver);
  if (read.gtin.empty() && !blurOver()) read = decode::stripesInBlur(gray, width, height, true, blurOver);
  blurMs = millis() - blurStart;
  return read;
}

void searchForSetup(uint32_t turn) {
  const int w = width / 2, h = height / 2;
  std::string found;
  if (turn % 2) {
    found = decode::setupCode(gray + (h / 2) * width + w / 2, w, h, width);
  } else {
    halve();
    found = decode::setupCode(half, w, h, w);
  }
  if (found.empty()) return;
  auto *sent = new std::string(found);
  if (xQueueSend(setupCodes, &sent, 0) != pdTRUE) delete sent;
}

void run(void *) {
  while (wanted) {
    camera_fb_t *frame = esp_camera_fb_get();
    if (!frame) {
      delay(100);
      continue;
    }
    taken++;
    const uint32_t start = millis();
    const bool ok = unpack(frame->buf, frame->len);
    esp_camera_fb_return(frame);
    if (ok) {
      unpackMs = millis() - start;
      sharpness = measureSharpness();
      adjustBrightness();
      try {
        if (forSetup) {
          searchForSetup(pictures++);
          delay(1);
          continue;
        }
        const decode::Read found = search(pictures);
        if (!found.gtin.empty()) {
          Read read = {};
          strlcpy(read.gtin, found.gtin.c_str(), sizeof read.gtin);
          read.sure = found.sure;
          xQueueSend(reads, &read, 0);
        }
      } catch (const std::exception &e) {
        log_w("Could not search a picture: %s", e.what());
      }
      lastMs = millis() - start;
      pictures++;
    } else {
      log_w("Skipped a damaged picture");
    }
    delay(1);
  }
  running = false;
  vTaskDelete(nullptr);
}

bool start() {
  if (!gray) gray = static_cast<uint8_t *>(ps_malloc(MAX_WIDTH * MAX_HEIGHT));
  if (!half) half = static_cast<uint8_t *>(ps_malloc(HALF_SIZE));
  if (!strip) strip = static_cast<uint8_t *>(jpeg_calloc_align(STRIP_BYTES, 16));
  if (!reads) reads = xQueueCreate(4, sizeof(Read));
  if (!setupCodes) setupCodes = xQueueCreate(1, sizeof(std::string *));
  if (!gray || !half || !strip || !reads || !setupCodes) return false;
  wanted = running = true;
  // Same core as loop(), because the other one has a watchdog that a long search would set off.
  if (xTaskCreatePinnedToCore(run, "camera_reader", 40 * 1024, nullptr, 1, nullptr, 1) == pdPASS) return true;
  running = false;
  return false;
}

}  // namespace

bool begin() { return start(); }

bool beginSetup() {
  forSetup = true;
  return start();
}

bool nextSetup(std::string &code) {
  std::string *found;
  if (!setupCodes || xQueueReceive(setupCodes, &found, 0) != pdTRUE) return false;
  code = *found;
  delete found;
  return true;
}

void stop() {
  wanted = false;
  while (running) delay(10);
}

bool next(Read &read) { return xQueueReceive(reads, &read, 0) == pdTRUE; }
Status status() { return {taken, pictures, lastMs, unpackMs, stripesMs, blurMs, sharpness}; }

}  // namespace camera_reader
#endif
