import { expect, test } from "vitest";
import { describeFirmware } from "../src/firmware";

const latest = { id: "aaaaaaaa", date: 2000 };
const status = (sent: string | null, now: typeof latest | null = latest) => describeFirmware(sent, now).status;

test("says whether a board has the latest firmware", () => {
  expect(status("aaaaaaaa camera 1000")).toBe("Up to date");
  expect(describeFirmware("bbbbbbbb camera-test 1000", latest)).toEqual({
    version: "bbbbbbbb (camera-test)", status: "Update available", outdated: true,
  });
  expect(status("bbbbbbbb camera 3000")).toBe("Newer than this site's version");
  expect(status("aaaaaaaa+ camera 1000")).toBe("Built with changes that aren't on GitHub");
  expect(status("0.3.0")).toBe("Update available"); // from before versions were named
});

test("doesn't guess", () => {
  expect(status("bbbbbbbb camera 1000", null)).toBeNull();
  expect(describeFirmware(null, latest).version).toBe("Unknown");
  expect(status("pretend")).toBeNull();
  expect(status("unknown camera 0")).toBeNull();
});
