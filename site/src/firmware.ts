import { LATEST } from "./latest-firmware";

export interface Firmware {
  /** What to show for the version itself. */
  version: string;
  status: string | null;
  outdated: boolean;
}

/** Reads what a board sends: "<id> <build> <date of its code>". See firmware/src/firmware_version.h. */
export function describeFirmware(sent: string | null, latest = LATEST): Firmware {
  const [, id, changed, build, date] = /^([0-9a-f]{8})(\+?) (\S+) (\d+)$/.exec(sent ?? "") ?? [];
  if (!id) {
    // Versions before this one sent a plain number.
    const old = /^\d+\.\d+\.\d+$/.test(sent ?? "");
    return { version: sent ?? "Unknown", status: old ? "Update available" : null, outdated: old };
  }
  const version = `${id}${changed} (${build})`;
  if (changed) return { version, status: "Built with changes that aren't on GitHub", outdated: false };
  if (!latest) return { version, status: null, outdated: false };
  if (id === latest.id) return { version, status: "Up to date", outdated: false };
  // From another branch, or the site hasn't caught up.
  if (Number(date) > latest.date) return { version, status: "Newer than this site's version", outdated: false };
  return { version, status: "Update available", outdated: true };
}
