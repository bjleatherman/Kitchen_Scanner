import type { Child, FC } from "hono/jsx";

// The pieces every page is built from. The look itself is in public/style.css.

/** A message shown once, on the next page. */
export interface Flash {
  text: string;
  bad?: boolean;
  undo?: { action: string; fields: Record<string, string> };
}

const ICONS = {
  scans: "M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2M8 8v8M12 8v8M16 8v8",
  list: "M9 6h11M9 12h11M9 18h11M4 6l.8.8L6.5 5M4 12l.8.8 1.7-1.8M4 18l.8.8 1.7-1.8",
  items: "M5 9h14v10a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1zM4 4h16v5H4zM10 13h4",
  settings: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4",
  simulate: "M10 3v6l-5 9a2 2 0 0 0 1.7 3h10.6a2 2 0 0 0 1.7-3l-5-9V3M8 3h8M7.5 15h9",
  check: "M5 12.5l4.5 4.5L19 7.5",
  cross: "M6 6l12 12M18 6L6 18",
  clock: "M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z",
  repeat: "M4 11a6 6 0 0 1 6-5h9M16 3l3 3-3 3M20 13a6 6 0 0 1-6 5H5M8 21l-3-3 3-3",
  question: "M9.4 9.4a2.7 2.7 0 1 1 3.7 2.5c-.7.3-1.1.8-1.1 1.6M12 16.6v.1M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z",
  back: "M15 5l-7 7 7 7",
  next: "M9 5l7 7-7 7",
  cart: "M3 4h2l2.4 11h10.4L20 7H6M9 19.5v.1M16.5 19.5v.1",
  plus: "M12 5v14M5 12h14",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l4.5 4.5",
  alert: "M12 5v9M12 18.5v.1",
  store: "M4 10v9a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-9M3 9.5L5 4h14l2 5.5zM9.5 20v-5h5v5",
  camera: "M4 8h3.5L9 5.5h6L16.5 8H20v11H4zM12 10a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4z",
  scanner: "M4 5h16v8H4zM8 9.5h8M8.5 16.5L7 20M12 16.5V20M15.5 16.5L17 20",
} as const;
export type IconName = keyof typeof ICONS;

export const Icon: FC<{ name: IconName }> = ({ name }) => (
  <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[name]} /></svg>
);

/** Bar positions and widths of a made-up barcode, used as decoration. */
const BARS = [[0, 6], [10, 2], [15, 9], [28, 3], [34, 3], [42, 8], [54, 2], [59, 5], [69, 10], [83, 2], [88, 6], [98, 3], [105, 8], [117, 3]];
const Bars: FC = () => (
  <svg class="bars" viewBox="0 0 120 60" preserveAspectRatio="none" aria-hidden="true">
    {BARS.map(([x, w]) => <rect x={x} y="0" width={w} height="60" />)}
  </svg>
);

const TABS: [href: string, label: string, icon: IconName][] = [
  ["/", "Scans", "scans"], ["/list", "List", "list"], ["/items", "Items", "items"], ["/settings", "Settings", "settings"],
];
/** Pages without a tab of their own light up the one they belong to. */
const PARENTS: [prefix: string, tab: string][] = [
  ["/scans/", "/"], ["/items/", "/items"], ["/scanners/", "/settings"], ["/household/", "/settings"],
  ["/account/", "/settings"], ["/join/", "/settings"], ["/store", "/settings"], ["/settings/", "/settings"],
];

export const Tab: FC<{ href: string; label: string; icon: IconName; current: boolean }> = (p) => (
  <a href={p.href} aria-current={p.current ? "page" : undefined}><Icon name={p.icon} />{p.label}</a>
);

export interface PageOptions {
  /** The line under the title. */
  lead?: Child;
  /** The big text at the top, when it should differ from the browser tab's title. */
  heading?: string;
  back?: { href: string; label: string };
  notice?: string;
  signedOut?: boolean;
  flash?: Flash;
}

export const Page: FC<PageOptions & { title: string; path: string; children?: Child }> = (p) => {
  const tab = PARENTS.find(([prefix]) => p.path.startsWith(prefix))?.[1] ?? p.path;
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="theme-color" content="#ffd02e" media="(prefers-color-scheme: light)" />
        <meta name="theme-color" content="#2b2610" media="(prefers-color-scheme: dark)" />
        <title>{p.title === "Kitchen Scanner" ? p.title : `${p.title} · Kitchen Scanner`}</title>
        <link rel="preload" href="/fonts/gabarito.woff2" as="font" type="font/woff2" crossorigin="" />
        <link rel="preload" href="/fonts/figtree.woff2" as="font" type="font/woff2" crossorigin="" />
        <link rel="stylesheet" href="/style.css" />
        <link rel="icon" href="/icon.svg" type="image/svg+xml" />
        <link rel="apple-touch-icon" href="/icon-192.png" />
        <link rel="manifest" href="/manifest.webmanifest" />
        <script src="/app.js" defer />
        <script src="/zoom.js" defer />
      </head>
      <body class={p.signedOut ? "signed-out" : undefined}>
        <header>
          <div class="top">
            <a class="brand" href="/"><img src="/icon.svg" alt="" width="32" height="32" />Kitchen Scanner</a>
            {!p.signedOut && (
              <nav aria-label="Main">
                {TABS.map(([href, label, icon]) => <Tab href={href} label={label} icon={icon} current={tab === href} />)}
              </nav>
            )}
          </div>
          <div class="hero">
            {p.back && <a class="back" href={p.back.href}><Icon name="back" />{p.back.label}</a>}
            <h1>{p.heading ?? p.title}</h1>
            {p.lead && <div class="lead">{p.lead}</div>}
          </div>
          <Bars />
        </header>
        <main>
          {p.notice && <p class="notice" role="status">{p.notice}</p>}
          {p.children}
        </main>
        {p.flash && (
          <div class={p.flash.bad ? "toast bad" : "toast"} role="status">
            <Icon name={p.flash.bad ? "question" : "check"} />
            <span>{p.flash.text}</span>
            {p.flash.undo && <Button action={p.flash.undo.action} label="Undo" kind="plain" fields={p.flash.undo.fields} />}
          </div>
        )}
      </body>
    </html>
  );
};

type Kind = "main" | "quiet" | "plain" | "danger";

/** A button that does something, as its own small form. */
export const Button: FC<{
  action: string; label: string; kind?: Kind; icon?: IconName; hint?: string; fields?: Record<string, string>;
}> = (p) => (
  <form method="post" action={p.action}>
    {Object.entries(p.fields ?? {}).map(([name, value]) => <input type="hidden" name={name} value={value} />)}
    <button class={p.kind} aria-label={p.hint}>{p.icon && <Icon name={p.icon} />}{p.label}</button>
  </form>
);

/** A second tap for things that are hard to take back. Works without scripts. */
export const Confirm: FC<{ label: string; question: string; action: string; yes: string }> = (p) => (
  <details class="confirm">
    <summary>{p.label}</summary>
    <div>
      <p>{p.question}</p>
      <Button action={p.action} label={p.yes} kind="danger" />
    </div>
  </details>
);

/** Kroger and Open Food Facts keep a larger copy of each picture at a predictable address. */
export function largerPicture(src: string): string | undefined {
  const larger = src
    .replace(/^(https:\/\/www\.kroger\.com\/product\/images\/)(?:thumbnail|small|medium|large)\//, "$1xlarge/")
    .replace(/^(https:\/\/images\.openfoodfacts\.org\/.+)\.\d+\.jpg$/, "$1.full.jpg");
  return larger === src ? undefined : larger;
}

/** A picture that opens full screen when tapped. See public/zoom.js. */
export const Zoom: FC<{ src: string; name: string | null; children: Child }> = ({ src, name, children }) => (
  <a class="zoom" href={src} data-full={largerPicture(src)} data-name={name ?? undefined} aria-label={`Enlarge picture${name ? ` of ${name}` : ""}`}>
    {children}
    <span class="magnifier"><Icon name="search" /></span>
  </a>
);

/** An item's picture, or a coloured tile with its first letter. */
export const Thumb: FC<{ src: string | null; name: string | null }> = ({ src, name }) => {
  if (src) return <Zoom src={src} name={name}><img class="thumb" src={src} alt="" loading="lazy" /></Zoom>;
  const hue = [...(name ?? "")].reduce((n, ch) => n + ch.charCodeAt(0), 0) % 5;
  return (
    <span class={name ? `thumb hue${hue}` : "thumb"} aria-hidden="true">
      {name ? name[0]!.toUpperCase() : <Icon name="scans" />}
    </span>
  );
};
