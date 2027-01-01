#ifdef CAMERA_READER
#include "camera_reader.h"

#include <Arduino.h>
#include <esp_camera.h>
#include <esp_jpeg_dec.h>

#include <atomic>
#include <exception>

#include "camera.h"
#include "decode.h"

namespace camera_reader {
namespace {

constexpr int MAX_WIDTH = 1600, MAX_HEIGHT = 1200;
constexpr int HALF_SIZE = (MAX_WIDTH / 2) * (MAX_HEIGHT / 2);
constexpr int STRIP_BYTES = MAX_WIDTH * 16 * 2;  // the decoder hands over 8 or 16 rows at a time

// One core unpacks the next picture while the other searches the last one.
struct Picture {
  uint8_t *gray = nullptr, *half = nullptr;  // full size, and half size
  int width = 0, height = 0;
};
Picture pictureBuffers[2];
uint8_t *strip;
QueueHandle_t unused, unpacked;  // hold pointers to pictureBuffers
QueueHandle_t reads, setupCodes;
bool forSetup = false;
std::atomic<bool> wanted{false};
std::atomic<int> running{0};  // tasks
std::atomic<uint32_t> taken{0}, pictures{0}, unpackMs{0}, searchMs{0}, sharpness{0};

// Makes the half-size rows that belong to the full-size rows from `from` up to `to`.
void halve(Picture &p, int from, int to) {
  for (int y = from / 2; y < to / 2; y++) {
    const uint8_t *a = p.gray + 2 * y * p.width, *b = a + p.width;
    uint8_t *out = p.half + y * (p.width / 2);
    for (int x = 0; x < p.width / 2; x++) out[x] = (a[2 * x] + a[2 * x + 1] + b[2 * x] + b[2 * x + 1]) / 4;
  }
}

// Unpacks the camera's JPEG, keeping only the brightness.
bool unpack(uint8_t *jpeg, size_t size, Picture &p) {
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
  p.width = info.width;
  p.height = info.height;
  for (int i = 0; ok && i < blocks; i++) {
    ok = jpeg_dec_process(decoder, &io) == JPEG_ERR_OK;
    const size_t before = at;
    for (int b = 1; ok && b < io.out_size && at < total; b += 2) p.gray[at++] = strip[b];
    if (ok) halve(p, before / p.width, at / p.width);  // now, while these rows are in the fast cache
  }
  jpeg_dec_close(decoder);
  return ok && at == total;
}

// How strongly neighbouring pixels differ, compared with the picture's overall contrast.
uint32_t measureSharpness(const Picture &p) {
  int64_t sum = 0, squares = 0, steps = 0, n = 0;
  for (int y = p.height / 4; y < p.height * 3 / 4; y += 8) {
    const uint8_t *row = p.gray + y * p.width;
    for (int x = p.width / 4; x < p.width * 3 / 4; x += 2) {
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
void adjustBrightness(const Picture &p) {
  const int light = decode::middleRange(p.gray, p.width, p.height).light;
  const int step = light < 140 ? 1 : light > 235 ? -1 : 0;
  sensor_t *sensor = esp_camera_sensor_get();
  // The camera refuses a level past its limit, and stays at the last one.
  if (step && sensor) sensor->set_ae_level(sensor, sensor->status.ae_level + step);
}

// Keeps a hard picture from holding up the next one.
constexpr uint32_t SEARCH_LIMIT_MS = 1500;
uint32_t searchStart = 0;
bool searchOver() { return millis() - searchStart > SEARCH_LIMIT_MS; }

void searchForSetup(const Picture &p, uint32_t turn) {
  const int w = p.width / 2, h = p.height / 2;
  // Searching the whole picture in full detail takes too much memory and time. Take turns between
  // its middle, for small codes, and all of it at half size.
  const std::string found = turn % 2 ? decode::setupCode(p.gray + (h / 2) * p.width + w / 2, w, h, p.width)
                                     : decode::setupCode(p.half, w, h, w);
  if (found.empty()) return;
  auto *sent = new std::string(found);
  if (xQueueSend(setupCodes, &sent, 0) != pdTRUE) delete sent;
}

void searchForProduct(const Picture &p, uint32_t turn) {
  if (camera::testing()) return;  // the focus test only needs the sharpness, and quickly
  const decode::Read found = decode::search(p.gray, p.half, p.width, p.height, turn, searchOver);
  if (found.gtin.empty()) return;
  Read read = {};
  strlcpy(read.gtin, found.gtin.c_str(), sizeof read.gtin);
  read.sure = found.sure;
  xQueueSend(reads, &read, 0);
}

void runUnpacking(void *) {
  Picture *p = nullptr;
  while (wanted) {
    if (!p && xQueueReceive(unused, &p, pdMS_TO_TICKS(100)) != pdTRUE) continue;
    camera_fb_t *frame = camera::frame(200);
    if (!frame) {  // asleep, most of the time
      delay(20);
      continue;
    }
    taken++;
    const uint32_t start = millis();
    const bool ok = unpack(frame->buf, frame->len, *p);
    esp_camera_fb_return(frame);
    if (ok) {
      sharpness = measureSharpness(*p);
      adjustBrightness(*p);
      unpackMs = millis() - start;
      xQueueSend(unpacked, &p, portMAX_DELAY);  // always has room for both
      p = nullptr;
    } else {
      log_w("Skipped a damaged picture");
    }
    delay(1);
  }
  if (p) xQueueSend(unused, &p, 0);
  running--;
  vTaskDelete(nullptr);
}

void runSearching(void *) {
  while (wanted) {
    Picture *p;
    if (xQueueReceive(unpacked, &p, pdMS_TO_TICKS(100)) != pdTRUE) continue;
    searchStart = millis();
    try {
      forSetup ? searchForSetup(*p, pictures) : searchForProduct(*p, pictures);
    } catch (const std::exception &e) {
      log_w("Could not search a picture: %s", e.what());
    }
    searchMs = millis() - searchStart;
    pictures++;
    xQueueSend(unused, &p, 0);
    delay(1);
  }
  running--;
  vTaskDelete(nullptr);
}

bool start() {
  if (!strip) strip = static_cast<uint8_t *>(jpeg_calloc_align(STRIP_BYTES, 16));
  if (!reads) reads = xQueueCreate(4, sizeof(Read));
  if (!setupCodes) setupCodes = xQueueCreate(1, sizeof(std::string *));
  if (!unused) unused = xQueueCreate(2, sizeof(Picture *));
  if (!unpacked) unpacked = xQueueCreate(2, sizeof(Picture *));
  if (!strip || !reads || !setupCodes || !unused || !unpacked) return false;
  xQueueReset(unused);
  xQueueReset(unpacked);
  for (Picture &picture : pictureBuffers) {
    if (!picture.gray) picture.gray = static_cast<uint8_t *>(ps_malloc(MAX_WIDTH * MAX_HEIGHT));
    if (!picture.half) picture.half = static_cast<uint8_t *>(ps_malloc(HALF_SIZE));
    if (!picture.gray || !picture.half) return false;
    Picture *p = &picture;
    xQueueSend(unused, &p, 0);
  }
  wanted = true;
  running = 2;
  // Searching shares a core with loop(), because the other core has a watchdog that a long search
  // would set off. Unpacking is short enough for that one.
  if (xTaskCreatePinnedToCore(runSearching, "search", 40 * 1024, nullptr, 1, nullptr, 1) != pdPASS) {
    running = 0;
    return false;
  }
  if (xTaskCreatePinnedToCore(runUnpacking, "unpack", 8 * 1024, nullptr, 1, nullptr, 0) != pdPASS) {
    wanted = false;
    running--;
    return false;
  }
  return true;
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
Status status() { return {taken, pictures, unpackMs, searchMs, sharpness}; }

}  // namespace camera_reader
#endif
