// Small extras. Every page also works without this file.
{
  const $ = (selector) => document.querySelector(selector);

  // Show that a tap was heard, and ignore a second one. Kroger can take a few seconds.
  addEventListener("submit", (e) => {
    const button = e.submitter;
    if (e.target.method === "get") {
      // Searching is safe to repeat, so it is never blocked. The same search again leads to the
      // address the page is already at, and with a # in it the browser would only scroll.
      const to = new URL(e.target.action);
      to.search = new URLSearchParams(new FormData(e.target));
      button?.classList.add("busy");
      if (to.href !== location.href) return;
      e.preventDefault();
      return location.reload();
    }
    if (e.target.dataset.sent) return e.preventDefault();
    e.target.dataset.sent = "1";
    button?.classList.add("busy");
  });
  // Coming back with the back button can restore the page as it was left.
  addEventListener("pageshow", (e) => {
    if (!e.persisted) return;
    for (const form of document.querySelectorAll("[data-sent]")) delete form.dataset.sent;
    for (const button of document.querySelectorAll(".busy")) button.classList.remove("busy");
  });

  const toast = $(".toast");
  if (toast) {
    const hide = () => toast.matches(":hover, :focus-within") ? setTimeout(hide, 2000) : toast.classList.add("gone");
    setTimeout(hide, toast.matches(".bad") || toast.querySelector("form") ? 9000 : 4500);
  }

  const filter = $("[data-filter]");
  if (filter) {
    const rows = [...document.querySelectorAll(`${filter.dataset.filter} > li`)];
    const apply = () => {
      const words = filter.value.toLowerCase().split(/\s+/);
      for (const row of rows) row.hidden = !words.every((w) => row.textContent.toLowerCase().includes(w));
      $("[data-none]").hidden = rows.some((row) => !row.hidden);
    };
    filter.hidden = false;
    filter.addEventListener("input", apply);
    apply();
  }

  const share = $("[data-share]");
  if (share) {
    const field = $(share.dataset.share);
    const canShare = Boolean(navigator.share);
    share.textContent = canShare ? "Share link" : "Copy link";
    share.hidden = false;
    share.addEventListener("click", async () => {
      try {
        if (canShare) return await navigator.share({ url: field.value });
        await navigator.clipboard.writeText(field.value);
        share.textContent = "Copied";
      } catch {
        field.select();
      }
    });
  }

  // Ask the site for news while the page is on screen, and less often after 15 quiet minutes.
  const watch = (onNews) => {
    let last = null;
    let since = Date.now();
    let timer = 0;
    const ask = async () => {
      clearTimeout(timer);
      if (document.hidden) return;
      try {
        const res = await fetch("/live");
        if (res.redirected) return; // signed out
        if (res.ok) {
          const now = await res.text();
          if (last !== null && now !== last) since = Date.now();
          await onNews(JSON.parse(now), last !== null && now !== last);
          last = now;
        }
      } catch {
        // Offline for a moment, for example while joining the scanner's Wi-Fi.
      }
      timer = setTimeout(ask, Date.now() - since > 15 * 60_000 ? 60_000 : 4000);
    };
    document.addEventListener("visibilitychange", () => {
      since = Date.now();
      ask();
    });
    ask();
  };

  // Something was just added to the list, and there may be more. Going to the # in the address
  // takes the focus away, so wait until that is done.
  if (location.pathname === "/list" && location.search === "?added") {
    addEventListener("load", () => setTimeout(() => $("#elsewhere input").focus({ preventScroll: true })));
  }

  const pairing = $("[data-paired]");
  if (pairing) {
    pairing.hidden = false;
    watch(({ scanners }) => {
      if (scanners > Number(pairing.dataset.paired)) location.href = `${pairing.dataset.paired === "0" ? "/" : "/settings"}?notice=paired`;
    });
  }

  // The AI's answer fills in a form, so wait if someone is already typing.
  if ($("[data-reading]")) {
    const id = $("[data-reading]").dataset.reading;
    let ready = false;
    watch(({ readings }, changed) => {
      // It may also have finished just before the first look.
      ready ||= changed || (readings?.includes(id) && !readings.includes(`${id}waiting`));
      if (ready && !$("main :focus")) location.reload();
    });
  }

  // Phone photos are far larger than the scanner's. Shrink them to its size before sending.
  for (const input of document.querySelectorAll("[data-shrink]")) {
    input.addEventListener("change", async () => {
      const file = input.files[0];
      if (!file) return;
      const button = input.form.querySelector("button");
      button.disabled = true;
      try {
        const picture = await createImageBitmap(file, { imageOrientation: "from-image" });
        const scale = Math.min(1, (Number(input.dataset.shrink) || 1600) / Math.max(picture.width, picture.height));
        const canvas = document.createElement("canvas");
        canvas.width = picture.width * scale;
        canvas.height = picture.height * scale;
        canvas.getContext("2d").drawImage(picture, 0, 0, canvas.width, canvas.height);
        const jpeg = await new Promise((done) => canvas.toBlob(done, "image/jpeg", 0.85));
        const files = new DataTransfer();
        files.items.add(new File([jpeg], "photo.jpg", { type: "image/jpeg" }));
        input.files = files.files;
      } catch {
        // Sent as it is. The site says so if it can't use it.
      }
      button.disabled = false;
      if ("send" in input.dataset) input.form.requestSubmit(button);
    });
  }

  // Shops move their pictures. Where one is gone, show the item's first letter, or nothing if it was large.
  const gone = (img) => {
    const link = img.closest?.("a.zoom");
    if (!link) return;
    if (!img.matches(".thumb")) return link.remove();
    const name = link.dataset.name ?? "";
    const tile = document.createElement("span");
    tile.className = "thumb";
    if (name) tile.classList.add(`hue${[...name].reduce((n, ch) => n + ch.charCodeAt(0), 0) % 5}`);
    tile.textContent = name.charAt(0).toUpperCase() || "?";
    tile.setAttribute("aria-hidden", "true");
    link.replaceWith(tile);
  };
  document.addEventListener("error", (e) => e.target.matches?.("img") && gone(e.target), true);
  for (const img of document.querySelectorAll("a.zoom img")) {
    if (img.complete && !img.naturalWidth) img.decode().catch(() => gone(img));
  }

  if (location.pathname === "/" && $("nav")) {
    watch(async (_, changed) => {
      if (!changed || $("main :focus")) return;
      const res = await fetch("/");
      if (!res.ok || res.redirected) return;
      const next = new DOMParser().parseFromString(await res.text(), "text/html");
      const seen = new Set([...document.querySelectorAll("[data-id]")].map((row) => row.dataset.id));
      for (const row of next.querySelectorAll("[data-id]")) if (!seen.has(row.dataset.id)) row.classList.add("fresh");
      $(".hero").replaceWith(next.querySelector(".hero"));
      $("main").replaceWith(next.querySelector("main"));
    });
  }
}
