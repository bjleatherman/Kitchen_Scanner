// Shows a new scanner the home Wi-Fi and pairing code as a QR code, which it reads with its camera.
// All of it happens here in the browser. The Wi-Fi password is never sent to the site.
import qrcode from "/qrcode.js";

const $ = (selector) => document.querySelector(selector);
const form = $("#wifi");
const shown = $("#show-scanner");
const byHand = $("#by-hand");

/** Read by firmware/lib/core/src/setup_code.h. */
const setupCode = (code, ssid, password) =>
  `KS1:${code}:${encodeURIComponent(ssid)}:${encodeURIComponent(password)}`;

function draw(text) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const canvas = $("#qr");
  const margin = 4;
  const count = qr.getModuleCount() + 2 * margin;
  const scale = Math.ceil(1000 / count);
  canvas.width = canvas.height = count * scale;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#000";
  for (let y = 0; y < qr.getModuleCount(); y++) {
    for (let x = 0; x < qr.getModuleCount(); x++) {
      if (qr.isDark(y, x)) ctx.fillRect((x + margin) * scale, (y + margin) * scale, scale, scale);
    }
  }
}

let awake;
const stayOn = async () => {
  if (shown.hidden || document.hidden) return;
  awake = await navigator.wakeLock?.request("screen").catch(() => undefined);
};
document.addEventListener("visibilitychange", stayOn);

form.addEventListener("submit", (e) => {
  e.preventDefault();
  e.stopPropagation(); // app.js would wait for a page that never comes
  draw(setupCode(form.dataset.code, form.elements.ssid.value, form.elements.password.value));
  form.hidden = true;
  shown.hidden = false;
  shown.scrollIntoView({ block: "center" });
  stayOn();
});
$("#edit-wifi").addEventListener("click", () => {
  shown.hidden = true;
  form.hidden = false;
  awake?.release();
  form.elements.password.focus();
});

form.hidden = false;
byHand.open = false;
