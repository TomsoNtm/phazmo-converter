import test from "node:test";
import assert from "node:assert/strict";
import { toSourceUrl, withoutTracking } from "../src/text.ts";

const VIDEO = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

test("every address of a video becomes the same one, without its playlist", () => {
  for (const url of [
    VIDEO, "http://youtube.com/watch?v=dQw4w9WgXcQ", " https://m.youtube.com/watch?app=desktop&v=dQw4w9WgXcQ ",
    "https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RDAMVM123", "https://youtu.be/dQw4w9WgXcQ?si=abc&t=10",
    "https://www.youtube.com/shorts/dQw4w9WgXcQ", "https://www.youtube.com/live/dQw4w9WgXcQ?feature=share",
    "HTTPS://WWW.YOUTUBE.COM/watch?v=dQw4w9WgXcQ",
  ]) assert.equal(toSourceUrl(url), VIDEO, url);
});

test("SoundCloud tracks lose the tracking and keep the secret of a private one", () => {
  assert.equal(toSourceUrl("https://m.soundcloud.com/artist/song?in=a/sets/b&utm_source=x#t=1"), "https://soundcloud.com/artist/song");
  assert.equal(toSourceUrl("https://soundcloud.com/artist/song/s-AbC123?si=1"), "https://soundcloud.com/artist/song/s-AbC123");
  assert.equal(toSourceUrl("https://soundcloud.com/artist/song?secret_token=s-Ab"), "https://soundcloud.com/artist/song?secret_token=s-Ab");
  assert.equal(toSourceUrl("https://on.soundcloud.com/AbCd1"), "https://on.soundcloud.com/AbCd1");
});

test("other addresses are refused", () => {
  for (const text of [
    "", "mezo ważne", "https://", "javascript:alert(1)", "file:///C:/a.mp3", "youtube.com/watch?v=dQw4w9WgXcQ",
    "https://www.youtube.com/playlist?list=PL123", "https://www.youtube.com/@artist", "https://youtu.be/", "https://youtube.com/watch?v=short",
    "https://soundcloud.com/artist", "https://soundcloud.com/artist/sets/album", "https://on.soundcloud.com/",
    "https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ", "https://evil.example/?u=soundcloud.com/a/b", "https://youtube.com@evil.example/watch?v=dQw4w9WgXcQ",
    "https://notsoundcloud.com/a/b", "https://open.spotify.com/track/123", `${VIDEO} ${VIDEO}`,
  ]) assert.equal(toSourceUrl(text), null, text);
});

test("the address of a watched playlist stays the same, however it was shared", () => {
  const list = "https://www.youtube.com/playlist?list=PL1";
  assert.equal(withoutTracking(`${list}&si=abc&utm_source=x`), list);
  assert.equal(withoutTracking("https://soundcloud.com/a/sets/b?si=1&utm_medium=text#t"), "https://soundcloud.com/a/sets/b#t");
  assert.equal(withoutTracking(`${list}&site=1`), `${list}&site=1`);
  assert.equal(withoutTracking("just words?si=1"), "just words?si=1");
});
