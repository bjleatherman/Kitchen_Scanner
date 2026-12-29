// Opens a picture full screen, where it can be zoomed and moved around.
// Without this file, tapping a picture opens the picture itself.
{
  const MAX = 8;
  const DOUBLE_TAP = 3;
  const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

  let view = null;

  const build = () => {
    const dialog = document.createElement("dialog");
    dialog.className = "viewer";
    const stage = document.createElement("div");
    stage.className = "stage";
    const img = document.createElement("img");
    img.draggable = false;
    stage.append(img);
    const bar = document.createElement("div");
    bar.className = "viewer-bar";
    const button = (label, text, act) => {
      const b = document.createElement("button");
      b.type = "button";
      b.setAttribute("aria-label", label);
      b.textContent = text;
      b.addEventListener("click", act);
      return b;
    };
    const close = button("Close", "✕", () => dialog.close());
    close.classList.add("viewer-close");

    // The picture is drawn to fit the screen, then scaled and moved from its middle.
    let scale = 1, x = 0, y = 0;
    const draw = () => {
      const { clientWidth: w, clientHeight: h } = stage;
      const fit = Math.min(w / (img.naturalWidth || w), h / (img.naturalHeight || h));
      // It can be moved only as far as its edges stick out.
      const roomX = Math.max(0, (img.naturalWidth * fit * scale - w) / 2);
      const roomY = Math.max(0, (img.naturalHeight * fit * scale - h) / 2);
      x = clamp(x, -roomX, roomX);
      y = clamp(y, -roomY, roomY);
      img.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
      out.disabled = scale <= 1;
      into.disabled = scale >= MAX;
      stage.classList.toggle("zoomed", scale > 1);
    };
    /** Zooms while keeping the spot under the finger or pointer where it is. */
    const zoomTo = (next, atX = innerWidth / 2, atY = innerHeight / 2, smooth = false) => {
      next = clamp(next, 1, MAX);
      const box = stage.getBoundingClientRect();
      const dx = atX - box.left - box.width / 2, dy = atY - box.top - box.height / 2;
      x = dx - (dx - x) * (next / scale);
      y = dy - (dy - y) * (next / scale);
      scale = next;
      img.classList.toggle("smooth", smooth);
      draw();
    };
    const out = button("Zoom out", "−", () => zoomTo(scale / 1.6, undefined, undefined, true));
    const into = button("Zoom in", "+", () => zoomTo(scale * 1.6, undefined, undefined, true));
    bar.append(out, into);

    const onPicture = (e) => {
      const { clientWidth: w, clientHeight: h } = stage;
      const fit = Math.min(w / img.naturalWidth, h / img.naturalHeight) * scale;
      return Math.abs(e.clientX - w / 2 - x) <= img.naturalWidth * fit / 2
        && Math.abs(e.clientY - h / 2 - y) <= img.naturalHeight * fit / 2;
    };

    const fingers = new Map();
    let moved = false, lastTap = null, leaving = false;
    const pinch = () => {
      const [a, b] = [...fingers.values()];
      return { gap: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    };
    stage.addEventListener("pointerdown", (e) => {
      if (e.button) return;
      if (!fingers.size) moved = leaving = false;
      stage.setPointerCapture(e.pointerId);
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY, fromX: e.clientX, fromY: e.clientY });
      if (fingers.size > 1) moved = true;
      img.classList.remove("smooth");
    });
    stage.addEventListener("pointermove", (e) => {
      const finger = fingers.get(e.pointerId);
      if (!finger) return;
      const before = fingers.size === 2 ? pinch() : null;
      const dx = e.clientX - finger.x, dy = e.clientY - finger.y;
      finger.x = e.clientX;
      finger.y = e.clientY;
      if (Math.hypot(finger.x - finger.fromX, finger.y - finger.fromY) > 8) moved = true;
      if (before) {
        const now = pinch();
        x += now.x - before.x;
        y += now.y - before.y;
        zoomTo(scale * now.gap / before.gap, now.x, now.y);
      } else if (fingers.size === 1 && moved) {
        x += dx;
        y += dy;
        draw();
      }
    });
    const lift = (e) => {
      if (!fingers.delete(e.pointerId) || fingers.size || moved || e.type === "pointercancel") return;
      const tap = { x: e.clientX, y: e.clientY, at: e.timeStamp };
      if (lastTap && tap.at - lastTap.at < 350 && Math.hypot(tap.x - lastTap.x, tap.y - lastTap.y) < 30) {
        lastTap = null;
        zoomTo(scale > 1 ? 1 : DOUBLE_TAP, tap.x, tap.y, true);
      } else if (!onPicture(e)) {
        leaving = true;
      } else {
        lastTap = tap;
      }
    };
    stage.addEventListener("pointerup", lift);
    stage.addEventListener("pointercancel", lift);
    // Closed on the click that ends the tap. Any earlier, and that click would land on the page behind.
    stage.addEventListener("click", () => leaving && dialog.close());
    stage.addEventListener("wheel", (e) => {
      e.preventDefault();
      const pixels = e.deltaY * (e.deltaMode ? 30 : 1);
      zoomTo(scale * Math.exp(-clamp(pixels, -200, 200) * (e.ctrlKey ? 0.01 : 0.002)), e.clientX, e.clientY);
    }, { passive: false });
    dialog.addEventListener("keydown", (e) => {
      const step = { ArrowLeft: [80, 0], ArrowRight: [-80, 0], ArrowUp: [0, 80], ArrowDown: [0, -80] }[e.key];
      if (e.key === "+" || e.key === "=") into.click();
      else if (e.key === "-") out.click();
      else if (e.key === "0") zoomTo(1, undefined, undefined, true);
      else if (step) {
        x += step[0];
        y += step[1];
        draw();
      } else return;
      e.preventDefault();
    });
    addEventListener("resize", () => dialog.open && draw());
    img.addEventListener("load", draw);
    dialog.append(stage, close, bar);
    document.body.append(dialog);

    return (link) => {
      const src = link.href;
      scale = 1;
      x = y = 0;
      fingers.clear();
      lastTap = null;
      leaving = false;
      img.classList.remove("smooth");
      img.src = src;
      img.alt = link.dataset.name ?? "";
      dialog.setAttribute("aria-label", img.alt || "Picture");
      dialog.showModal();
      draw();
      // Shops keep a larger copy. Show the small one until it arrives, or for good if it doesn't exist.
      if (link.dataset.full) {
        const full = new Image();
        full.onload = () => {
          if (dialog.open && img.src === src && full.naturalWidth > img.naturalWidth) img.src = full.src;
        };
        full.src = link.dataset.full;
      }
    };
  };

  document.addEventListener("click", (e) => {
    const link = e.target.closest?.("a.zoom");
    if (!link || e.ctrlKey || e.metaKey || e.shiftKey || !window.HTMLDialogElement) return;
    e.preventDefault();
    view ??= build();
    view(link);
  });
}
