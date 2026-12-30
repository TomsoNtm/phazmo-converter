// node --test tests/*.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { friendlyError } from "../src/errors.ts";
import { updateStatusText } from "../src/text.ts";

test("the update status shows percent and size", () => {
  const MB = 1024 * 1024;
  assert.equal(updateStatusText({ stage: "downloading", downloaded: 11.1 * MB, total: 23 * MB }), "Downloading… 48% (11.1 / 23.0 MB)");
  assert.equal(updateStatusText({ stage: "downloading", downloaded: 2 * MB, total: 0 }), "Downloading… 2.0 MB");
  assert.equal(updateStatusText({ stage: "verifying", downloaded: 0, total: 0 }), "Verifying SHA-256…");
  assert.equal(updateStatusText({ stage: "installing", downloaded: 0, total: 0 }), "Installing & restarting…");
});

test("errors of the updater keep their own words", () => {
  for (const text of [
    "Phazmo cannot write to its own folder. Move it to another folder, or use the Setup file from GitHub.",
    "The downloaded file does not match its SHA-256 checksum, so it was deleted.",
    "This release has no checksum for the file, so it was not downloaded.",
    "This release does not have all its files yet. Try again later.",
  ]) assert.equal(friendlyError(text).text, text);
});
