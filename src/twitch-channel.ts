/** Accept only Twitch logins or canonical Twitch channel links, never arbitrary URLs. */
export function twitchChannel(input: string): string {
  let channel = input.trim();
  if (/^https?:\/\//i.test(channel)) {
    const url = new URL(channel);
    if (
      !["twitch.tv", "www.twitch.tv", "m.twitch.tv"].includes(url.hostname) ||
      url.username ||
      url.password ||
      url.port
    )
      throw new Error("Paste a Twitch channel link.");
    channel = url.pathname.replace(/^\//, "").replace(/\/$/, "");
  }
  channel = channel.replace(/^@/, "").toLowerCase();
  if (
    !/^[a-z0-9_]{1,40}$/.test(channel) ||
    ["videos", "directory", "downloads", "settings", "subscriptions"].includes(
      channel,
    )
  )
    throw new Error("Enter the streamer name or their Twitch link.");
  return channel;
}
