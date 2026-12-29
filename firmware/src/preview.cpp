#if defined(CAMERA_READER) && defined(BENCH_SCANNER_ONLY)
#include "preview.h"

#include <Arduino.h>
#include <WebServer.h>
#include <WiFi.h>
#include <esp_random.h>

#include "camera.h"
#include "camera_reader.h"

namespace preview {
namespace {

WebServer server(80);
std::string lastRead;

const char PAGE[] = R"(<!doctype html><meta charset=utf-8>
<meta name=viewport content='width=device-width'><title>Kitchen Camera</title>
<style>body{font:18px system-ui;margin:0;background:#111;color:#eee}img{width:100%;display:block}
p{margin:.6em 1em}b{font-size:1.6em}</style>
<img id=i alt='What the camera sees'><p>Sharpness <b id=s>-</b> (higher is better)<p>Last read: <b id=r>-</b>
<script>
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{for(;;){try{
 const b=await(await fetch('/picture')).blob(),old=i.src;i.src=URL.createObjectURL(b);if(old)URL.revokeObjectURL(old);
 const t=(await(await fetch('/status')).text()).split(' ');s.textContent=t[0];r.textContent=t[1]||'-';
}catch(e){}await sleep(200)}})()
</script>)";

}  // namespace

void begin() {
  char password[9];
  snprintf(password, sizeof password, "%08lu", (unsigned long)(esp_random() % 100000000));
  WiFi.mode(WIFI_AP);
  WiFi.softAP("Kitchen Camera", password);
  Serial.printf("\nTo see what the camera sees, join the Wi-Fi network \"Kitchen Camera\" with password %s,\n"
                "then open http://%s\n\n", password, WiFi.softAPIP().toString().c_str());

  server.on("/", [] { server.send(200, "text/html", PAGE); });
  server.on("/picture", [] {
    camera::Photo photo = camera::take();
    if (!photo.jpeg) return server.send(503);
    server.setContentLength(photo.size);
    server.send(200, "image/jpeg", "");
    server.client().write(photo.jpeg, photo.size);
    free(photo.jpeg);
  });
  server.on("/status", [] {
    server.send(200, "text/plain", String(camera_reader::status().sharpness) + " " + lastRead.c_str());
  });
  server.begin();
}

void update(const std::string &read) {
  lastRead = read;
  server.handleClient();
}

}  // namespace preview
#endif
