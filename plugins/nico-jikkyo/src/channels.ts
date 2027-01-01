/** What a live service or a recording's programme says of its channel. */
export interface ChannelInfo {
  name?: string | null;
  networkId?: number | null;
  serviceId?: number | null;
}

const NETWORK_BS = 4;
const NETWORK_CS1 = 6;
const NETWORK_CS2 = 7;
const NETWORK_BS4K = 11;

/** BS services whose jikkyo number is their service id. */
const BS = new Set([
  101, 103, 141, 151, 161, 171, 181, 191, 192, 193, 200, 201, 211, 222, 236, 252, 260, 263, 265,
]);

/** Each terrestrial jikkyo number's main services, over all regions. */
const TERRESTRIAL: Record<number, number[]> = {
  1: [
    1024, 10240, 11264, 12288, 13312, 14336, 15360, 16384, 17408, 18432, 19456, 20480, 21504, 22528,
    25600, 26624, 28672, 30720, 31744, 32768, 33792, 34816, 35840, 36864, 37888, 38912, 39936, 40960,
    41984, 43008, 44032, 45056, 46080, 47104, 48128, 49152, 50176, 51200, 52224, 53248, 54272, 55296,
    56320, 56832, 57344, 58368, 59392, 60416, 61440, 62464, 63488,
  ],
  2: [
    1032, 2056, 3080, 10248, 11272, 12296, 13320, 14344, 15368, 16392, 17416, 18440, 19464, 20488, 21512,
    22536, 30728, 31752, 32776, 34824, 35848, 36872, 37896, 47112, 48136, 49160, 50184, 51208, 52232,
    53256, 54280, 55304, 56328, 56840, 57352, 58376, 59400, 60424, 61448, 62472, 63496,
  ],
  4: [
    1040, 2088, 3112, 4120, 5136, 6176, 10264, 11288, 12312, 13336, 14360, 15384, 16408, 17440, 18448,
    19472, 20504, 21528, 22544, 30736, 31776, 32784, 34832, 35872, 36880, 37904, 47128, 51216, 52240,
    54288, 55312, 56352, 57376, 58408, 59432, 61464,
  ],
  5: [
    1064, 2072, 3104, 4128, 5144, 10272, 11296, 12320, 13344, 14368, 15392, 16416, 17448, 18464, 19480,
    20520, 21536, 22560, 30744, 31784, 34840, 35880, 47136, 51232, 52248, 56336, 57384, 58400, 59424,
    61472, 63520,
  ],
  6: [
    1048, 2064, 3096, 4112, 5152, 6168, 10256, 11280, 12304, 13328, 14352, 15376, 16400, 17424, 19488,
    20496, 21544, 22552, 30752, 31760, 32792, 34848, 35856, 37920, 47120, 51224, 52256, 55320, 56344,
    57360, 58384, 59408, 60432, 61456, 63504,
  ],
  7: [1072, 4144, 5160, 10288, 11312, 12336, 13360, 14384, 15408, 16432, 33840, 41008, 56360],
  8: [
    1056, 2080, 3088, 4136, 5168, 6160, 10280, 11304, 12328, 13352, 14376, 15400, 16424, 17432, 18456,
    19496, 20512, 21520, 30760, 31768, 34856, 35864, 36888, 37912, 47144, 52264, 55328, 56368, 57368,
    58392, 59416, 60440, 62480, 63544,
  ],
  9: [23608],
  10: [29752],
  11: [24632],
  12: [27704],
  13: [43056],
  14: [42032],
};

const TERRESTRIAL_BY_SERVICE = new Map(
  Object.entries(TERRESTRIAL).flatMap(([id, services]) => services.map((service) => [service, `jk${id}`])),
);

/** Stations by name (after NFKC), most specific first. `null`: a CS channel without a jikkyo. */
const NAMES: [RegExp, string | null][] = [
  [/^(TBSチャンネル|日テレ(NEWS|プラス|ジータス)|テレ朝チャンネル|フジテレビ(ONE|TWO|NEXT))/i, null],
  [/^NHK\s*BS\s*(プレミアム|P)/i, "jk103"],
  [/^NHK\s*BS/i, "jk101"],
  [/^BS\s*日テレ/i, "jk141"],
  [/^BS\s*朝日/i, "jk151"],
  [/^BS\s*[-−]?\s*TBS/i, "jk161"],
  [/^BS\s*(テレ東|ジャパン(?!ネクスト))/i, "jk171"],
  [/^BS\s*フジ/i, "jk181"],
  [/^WOWOW\s*プライム/i, "jk191"],
  [/^WOWOW\s*ライブ/i, "jk192"],
  [/^WOWOW\s*シネマ/i, "jk193"],
  [/^WOWOW\s*プラス/i, "jk252"],
  [/^(BS10\s*)?スターチャンネル/i, "jk201"],
  [/^(BS10|BS\s*Japanext)/i, "jk200"],
  [/^BS11/i, "jk211"],
  [/^BS12/i, "jk222"],
  [/^BS\s*アニマックス/i, "jk236"],
  [/^(J:COM\s*BS|BS松竹東急)/i, "jk260"],
  [/^BS\s*よしもと/i, "jk265"],
  [/^AT[-−]X/i, "jk333"],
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

export function foldName(name: string | null | undefined): string {
  return (name ?? "").normalize("NFKC").trim();
}

/** The jikkyo channel (`jk1`) of a channel, or `null` when it has none. */
export function jikkyoId({ name, networkId, serviceId }: ChannelInfo): string | null {
  if (networkId != null && serviceId != null) {
    if (networkId === NETWORK_BS) return bsId(serviceId);
    if (networkId === NETWORK_BS4K) return serviceId === 101 ? "jk103" : bsId(serviceId);
    if (networkId === NETWORK_CS1 || networkId === NETWORK_CS2) return serviceId === 333 ? "jk333" : null;
    // The low three bits number the services of one station.
    const station = TERRESTRIAL_BY_SERVICE.get(serviceId & ~7);
    if (networkId >= 0x7880 && networkId <= 0x7fef && station) return station;
  }
  const folded = foldName(name);
  return NAMES.find(([pattern]) => pattern.test(folded))?.[1] ?? null;
}

function bsId(serviceId: number): string | null {
  if (BS.has(serviceId)) return `jk${serviceId}`;
  // A sub-channel (142, 152) shares the jikkyo of its main one.
  const main = Math.floor(serviceId / 10) * 10 + 1;
  return BS.has(main) ? `jk${main}` : null;
}
