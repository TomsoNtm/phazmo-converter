// node --test tests/*.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { friendlyError, friendlyFolderError } from "../src/errors.ts";
import { linksInText, toLink } from "../src/text.ts";

const text = (raw: string, online = true) => friendlyError(raw, online).text;

test("known errors become a sentence", () => {
  const cases: [string, string][] = [
    ["SoundCloud API error (404): {}", "Track not found. It may be private or deleted"],
    ["ERROR: [youtube] dQw4w9WgXcQ: Video unavailable. This video is private", "Track not found. It may be private or deleted"],
    ["ERROR: [youtube] abc: Private video. Sign in if you've been granted access to this video", "Track not found. It may be private or deleted"],
    ["ERROR: [youtube] abc: Sign in to confirm you’re not a bot. Use --cookies-from-browser", "YouTube is limiting this connection. Wait a few minutes, then Retry"],
    ["Arch6 HTTP 429", "YouTube is limiting this connection. Wait a few minutes, then Retry"],
    ["SoundCloud API error (429): slow down", "SoundCloud is limiting this connection. Wait a few minutes, then Retry"],
    ["ERROR: unable to download video data: HTTP Error 403: Forbidden", "The site refused the download. Wait a few minutes, then Retry"],
    ["Arch6 CDN HTTP 403", "YouTube refused the download. Wait a few minutes, then Retry"],
    ["ERROR: [youtube] a: The uploader has not made this video available in your country", "Not available in your country"],
    ["ERROR: Unsupported URL: https://example.com/", "This link is not supported. Paste a link to a track or a playlist."],
    ["ERROR: [generic] '' is not a valid URL", "This link is not supported. Paste a link to a track or a playlist."],
    ["File not found on disk.", "The source file was moved or deleted"],
    ["Could not create the output folder: The system cannot find the path specified. (os error 3)", "Could not write to the library folder. Check that its drive is connected"],
    ["Could not save the finished file: There is not enough space on the disk. (os error 112)", "The disk is full. Free some space, then Retry"],
    ["Could not save the finished file: Access is denied. (os error 5)", "Windows refused access to this file or folder"],
    ["FFmpeg failed: [mov,mp4 @ 000001f2c4a1b2c0] moov atom not found", "The audio file is damaged or incomplete"],
    ["FFmpeg failed: [libmp3lame @ 000001f2c4a1b2c0] Unable to set quality", "This audio could not be converted"],
    ["Network error: error sending request for url (https://api-v2.soundcloud.com/resolve)", "The connection was lost or too slow. Check your internet, then try again"],
    ["Arch6 range 0-1048575 chunk timed out", "The connection was lost or too slow. Check your internet, then try again"],
    ["ERROR: [generic] Unable to download webpage: Failed to resolve 'youtub.example' ([Errno 11001] getaddrinfo failed)", "Could not reach this site. Check the link and your internet connection"],
  ];
  for (const [raw, wanted] of cases) assert.equal(text(raw), wanted, raw);
});

test("locked browser cookies point to Firefox", () => {
  for (const raw of [
    "ERROR: Failed to decrypt with DPAPI. See  https://github.com/yt-dlp/yt-dlp/issues/10927 for more info",
    "Error: dpapi decryption failed",
  ]) {
    const error = friendlyError(raw, true);
    assert.equal(error.text, "Windows locks the cookies of Chrome and Edge. Switch to Firefox in Settings", raw);
    assert.equal(error.isAgeGate, false);
  }
});

test("without internet the reason is named", () => {
  assert.equal(text("Network error: error sending request for url (https://x)", false), "No internet connection");
  assert.equal(text("Failed to resolve 'x' ([Errno 11001] getaddrinfo failed)", false), "No internet connection");
  assert.equal(text("File not found on disk.", false), "The source file was moved or deleted");
});

test("only the age gate offers the cookies button", () => {
  assert.equal(friendlyError("This video is age-restricted (Sign in to confirm your age).", true).isAgeGate, true);
  assert.equal(friendlyError("Arch6 HTTP 429", true).isAgeGate, false);
});

test("an unknown or already clear error keeps its words", () => {
  for (const raw of [
    'No match for "Artist — Title 404" on YouTube Music or SoundCloud.',
    'No match for "Artist — 429 Miles" on YouTube Music or SoundCloud.',
    'No match for "Private Video — Song" on YouTube Music or SoundCloud.',
    "This link is DRM-protected and cannot be downloaded directly.",
    "FFmpeg is not installed. Install it from the bar at the top.",
    "No audio stream available for this track",
  ]) assert.equal(text(raw), raw);
  assert.equal(text("ERROR: Something new. See https://example.com for help"), "Something new.");
});

test("plain text is not a link, an address without https:// is", () => {
  assert.equal(toLink("daft punk around the world"), null);
  assert.equal(toLink("mr.kitty"), null);
  assert.equal(toLink("AC/DC"), null);
  assert.equal(toLink("www.youtube.com/watch?v=abc"), "https://www.youtube.com/watch?v=abc");
  assert.equal(toLink(" soundcloud.com/a/b "), "https://soundcloud.com/a/b");
  assert.equal(toLink("artist.bandcamp.com"), "https://artist.bandcamp.com");
  assert.equal(toLink("spotify:track:4uLU6hMCjMI75M1A2tKUQC"), "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC");
});

test("links on separate lines stay separate", () => {
  assert.deepEqual(linksInText("https://a.com/1\r\nhttps://b.com/2\nhttps://a.com/1"), ["https://a.com/1", "https://b.com/2"]);
  assert.deepEqual(linksInText("Look: https://a.com/1, nice"), ["https://a.com/1"]);
  assert.deepEqual(linksInText("just words"), []);
});

test("a folder that cannot be found is not called a moved file", () => {
  for (const raw of ["The system cannot find the file specified. (os error 2)", "Error: (os error 3)"]) {
    assert.equal(friendlyFolderError(raw).text, "Folder not found or drive disconnected", raw);
  }
  assert.equal(friendlyFolderError("Access is denied. (os error 5)").text, "Windows refused access to this file or folder");
  assert.equal(friendlyFolderError("something (os error 32)").text, "The file is open in another program. Close it, then Retry");
});
