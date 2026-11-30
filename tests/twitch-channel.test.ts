import { test } from "node:test";
import assert from "node:assert/strict";
import { twitchChannel } from "../src/twitch-channel.js";

test("normalizes only Twitch channels and rejects misleading links", () => {
  for (const input of [
    "@Eggsterr",
    "https://www.twitch.tv/Eggsterr?ref=tv",
    "https://m.twitch.tv/eggsterr/",
  ])
    assert.equal(twitchChannel(input), "eggsterr");
  for (const input of [
    "https://twitch.tv.evil.test/eggsterr",
    "https://user@twitch.tv/eggsterr",
    "https://twitch.tv/videos/123",
    "../operator",
    "@",
    "https://twitch.tv:9999/eggsterr",
  ])
    assert.throws(() => twitchChannel(input));
});
