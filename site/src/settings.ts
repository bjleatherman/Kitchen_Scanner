import type { Env } from "./env";

/** Sent to the board with every check-in, so changes apply without reflashing. */
export interface DeviceSettings {
  /** Ignore the same barcode for this long. */
  cooldown_s: number;
  /** An item counts as shown to the scanner when it is closer than this. */
  present_mm: number;
  /** Take a photo when an item is held up this long with no readable barcode. */
  photo_after_ms: number;
  sound: boolean;
}

export const DEFAULTS: DeviceSettings = {
  cooldown_s: 10,
  present_mm: 120,
  photo_after_ms: 2000,
  sound: true,
};

const LIMITS = {
  cooldown_s: [1, 120],
  present_mm: [40, 400],
  photo_after_ms: [500, 10000],
} as const;

export async function getSettings(env: Env): Promise<DeviceSettings> {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'device'").first<{
    value: string;
  }>();
  return row ? { ...DEFAULTS, ...(JSON.parse(row.value) as Partial<DeviceSettings>) } : DEFAULTS;
}

export async function saveSettings(env: Env, form: Record<string, unknown>): Promise<void> {
  const number = (key: keyof typeof LIMITS) => {
    const n = Number(form[key]);
    const [min, max] = LIMITS[key];
    return form[key] && Number.isFinite(n) ? Math.round(Math.min(max, Math.max(min, n))) : DEFAULTS[key];
  };
  const next: DeviceSettings = {
    cooldown_s: number("cooldown_s"),
    present_mm: number("present_mm"),
    photo_after_ms: number("photo_after_ms"),
    sound: form.sound === "on",
  };
  await env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('device', ?)")
    .bind(JSON.stringify(next))
    .run();
}
