/** What a live service or a recording's programme says of its channel. */
export interface ChannelInfo {
  name?: string | null;
  serviceId?: number | null;
  channelType?: string | null;
}

/** The NX-Jikkyo channels of BS and CS, by service id. */
const SATELLITE = new Set([
  101, 103, 141, 151, 161, 171, 181, 191, 192, 193, 200, 201, 211, 222, 236, 252, 260, 263, 265, 333,
]);

/** Terrestrial stations by name (after NFKC), most specific first: their service ids differ by region. */
const TERRESTRIAL: [RegExp, string][] = [
  [/^NHK\s*(総合|G)/i, "jk1"],
  [/^NHK\s*(Eテレ|教育|E)/i, "jk2"],
  [
    /^(日テレ|日本テレビ|読売テレビ|ytv|中京テレビ|札幌テレビ|STV|ミヤギテレビ|広島テレビ|福岡放送|FBS)/i,
    "jk4",
  ],
  [/^(テレビ朝日|テレ朝|ABC|朝日放送|メ[ー〜~]テレ|名古屋テレビ|HTB|KHB|広島ホームテレビ|KBC)/i, "jk5"],
  [/^(TBS|MBS|毎日放送|CBC|HBC|TBC|RCC|RKB)/i, "jk6"],
  [/^(テレ東|テレビ東京|テレビ大阪|TVO|テレビ愛知|TVh|テレビ北海道|TVQ)/i, "jk7"],
  [
    /^(フジテレビ|関西テレビ|カンテレ|東海テレビ|UHB|北海道文化放送|仙台放送|TSS|テレビ新広島|TNC|テレビ西日本)/i,
    "jk8",
  ],
  [/^(TOKYO\s*MX|MX)/i, "jk9"],
  [/^テレ玉/, "jk10"],
  [/^tvk/i, "jk11"],
  [/^(チバテレ|千葉テレビ)/, "jk12"],
  [/^サンテレビ/, "jk13"],
  [/^KBS京都/i, "jk14"],
];

/** The NX-Jikkyo channel id (`jk1`) of a channel, or `null` when it has none. */
export function jikkyoId(channel: ChannelInfo): string | null {
  const type = channel.channelType ?? "";
  const serviceId = channel.serviceId ?? 0;
  if (type === "BS" || type === "CS" || type === "SKY") {
    if (SATELLITE.has(serviceId)) return `jk${serviceId}`;
    // A sub-channel (142, 152) shares the jikkyo of its main one.
    const main = Math.floor(serviceId / 10) * 10 + 1;
    return SATELLITE.has(main) ? `jk${main}` : null;
  }
  const name = (channel.name ?? "").normalize("NFKC").trim();
  for (const [pattern, id] of TERRESTRIAL) if (pattern.test(name)) return id;
  return null;
}
