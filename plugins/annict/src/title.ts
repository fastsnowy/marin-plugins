import type { Enrichment, NormalizedTitle, PlaybackMode, Program } from "@marin/host";

export type AnnictSeasonName = "WINTER" | "SPRING" | "SUMMER" | "AUTUMN";

export interface MediaContextInput {
  mode: PlaybackMode;
  stateTitle: string;
  source?: string | null;
  program?: Program | null;
  enrichment?: Enrichment | null;
  normalized?: NormalizedTitle | null;
}

export interface ExtractedMediaContext {
  rawTitle: string;
  seriesTitle: string;
  baseTitle: string;
  seriesKey: string;
  searchQueries: string[];
  seasonNumber: number | null;
  episodeNumber: number | null;
  episodeText: string | null;
  subtitle: string | null;
  broadcastYear: number | null;
  broadcastSeason: AnnictSeasonName | null;
}

const HALF_KANA_MAP: Record<string, string> = {
  ｦ: "ヲ", ｧ: "ァ", ｨ: "ィ", ｩ: "ゥ", ｪ: "ェ", ｫ: "ォ",
  ｬ: "ャ", ｭ: "ュ", ｮ: "ョ", ｯ: "ッ", ｰ: "ー",
  ｱ: "ア", ｲ: "イ", ｳ: "ウ", ｴ: "エ", ｵ: "オ",
  ｶ: "カ", ｷ: "キ", ｸ: "ク", ｹ: "ケ", ｺ: "コ",
  ｻ: "サ", ｼ: "シ", ｽ: "ス", ｾ: "セ", ｿ: "ソ",
  ﾀ: "タ", ﾁ: "チ", ﾂ: "ツ", ﾃ: "テ", ﾄ: "ト",
  ﾅ: "ナ", ﾆ: "ニ", ﾇ: "ヌ", ﾈ: "ネ", ﾉ: "ノ",
  ﾊ: "ハ", ﾋ: "ヒ", ﾌ: "フ", ﾍ: "ヘ", ﾎ: "ホ",
  ﾏ: "マ", ﾐ: "ミ", ﾑ: "ム", ﾒ: "メ", ﾓ: "モ",
  ﾔ: "ヤ", ﾕ: "ユ", ﾖ: "ヨ",
  ﾗ: "ラ", ﾘ: "リ", ﾙ: "ル", ﾚ: "レ", ﾛ: "ロ",
  ﾜ: "ワ", ﾝ: "ン", "｡": "。", "｢": "「", "｣": "」", "､": "、", "･": "・",
};

const DAKUTEN_MAP: Record<string, string> = {
  ｳ: "ヴ",
  ｶ: "ガ", ｷ: "ギ", ｸ: "グ", ｹ: "ゲ", ｺ: "ゴ",
  ｻ: "ザ", ｼ: "ジ", ｽ: "ズ", ｾ: "ゼ", ｿ: "ゾ",
  ﾀ: "ダ", ﾁ: "ヂ", ﾂ: "ヅ", ﾃ: "デ", ﾄ: "ド",
  ﾊ: "バ", ﾋ: "ビ", ﾌ: "ブ", ﾍ: "ベ", ﾎ: "ボ",
};

const HANDAKUTEN_MAP: Record<string, string> = {
  ﾊ: "パ", ﾋ: "ピ", ﾌ: "プ", ﾍ: "ペ", ﾎ: "ポ",
};

export function foldText(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const next = input[i + 1];
    if (next === "ﾞ" && DAKUTEN_MAP[ch]) {
      out += DAKUTEN_MAP[ch];
      i++;
      continue;
    }
    if (next === "ﾟ" && HANDAKUTEN_MAP[ch]) {
      out += HANDAKUTEN_MAP[ch];
      i++;
      continue;
    }
    if (HALF_KANA_MAP[ch]) {
      out += HALF_KANA_MAP[ch];
      continue;
    }
    const code = ch.charCodeAt(0);
    if (code >= 0xff01 && code <= 0xff5e) {
      out += String.fromCharCode(code - 0xfee0);
    } else if (code === 0x3000) {
      out += " ";
    } else if (ch === "♯" || ch === "＃") {
      out += "#";
    } else if (ch === "～" || ch === "∼") {
      out += "〜";
    } else {
      out += ch;
    }
  }
  return out.replace(/\s+/g, " ").trim();
}

const KANJI_DIGITS: Record<string, number> = {
  〇: 0, 零: 0,
  一: 1, 壱: 1,
  二: 2, 弐: 2,
  三: 3, 参: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

export function parseKanjiNumber(raw: string): number | null {
  if (!raw) return null;
  if (/^[0-9]+(?:\.[0-9]+)?$/.test(raw)) {
    const val = Number(raw);
    return Number.isFinite(val) ? val : null;
  }
  if (!/^[〇零一二三四五六七八九十百壱弐参]+$/.test(raw)) return null;

  if (!raw.includes("十") && !raw.includes("百")) {
    let acc = 0;
    for (const ch of raw) {
      const d = KANJI_DIGITS[ch];
      if (d === undefined) return null;
      acc = acc * 10 + d;
    }
    return acc;
  }

  let total = 0;
  let current = 0;
  for (const ch of raw) {
    if (ch === "百") {
      total += (current === 0 ? 1 : current) * 100;
      current = 0;
    } else if (ch === "十") {
      total += (current === 0 ? 1 : current) * 10;
      current = 0;
    } else {
      const d = KANJI_DIGITS[ch];
      if (d === undefined) return null;
      current = d;
    }
  }
  return total + current;
}

function seasonFromMonth(month1To12: number): AnnictSeasonName | null {
  if (month1To12 >= 1 && month1To12 <= 3) return "WINTER";
  if (month1To12 >= 4 && month1To12 <= 6) return "SPRING";
  if (month1To12 >= 7 && month1To12 <= 9) return "SUMMER";
  if (month1To12 >= 10 && month1To12 <= 12) return "AUTUMN";
  return null;
}

export function parseBroadcastPeriod(
  startAt?: string | null,
  dateHint?: string | null,
): { year: number | null; season: AnnictSeasonName | null } {
  if (startAt) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(startAt.trim());
    if (m) {
      const year = Number(m[1]);
      const month = Number(m[2]);
      return { year, season: seasonFromMonth(month) };
    }
  }
  if (dateHint) {
    if (dateHint.length === 8) {
      const year = Number(dateHint.slice(0, 4));
      const month = Number(dateHint.slice(4, 6));
      if (year >= 1970 && year <= 2100 && month >= 1 && month <= 12) {
        return { year, season: seasonFromMonth(month) };
      }
    } else if (dateHint.length === 6) {
      const year = 2000 + Number(dateHint.slice(0, 2));
      const month = Number(dateHint.slice(2, 4));
      if (month >= 1 && month <= 12) {
        return { year, season: seasonFromMonth(month) };
      }
    }
  }
  return { year: null, season: null };
}

function stripFileMetadata(
  raw: string,
  stripExtension: boolean,
): { cleaned: string; dateHint: string | null } {
  let s = raw.trim();
  const slashIdx = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
  if (slashIdx >= 0 && slashIdx < s.length - 1) {
    s = s.slice(slashIdx + 1);
  }
  if (stripExtension) {
    s = s.replace(/\.(?:m2ts|mts|ts|mp4|mkv|webm|avi|mov)$/i, "");
  }
  s = foldText(s);

  let dateHint: string | null = null;
  const dateMatch = /(?:^|\[|\b)(20\d{6}|\d{6})(?:[-_]\d{4,6})?(?:\]|\b|_)/.exec(s);
  if (dateMatch) {
    dateHint = dateMatch[1];
  }

  // 先頭の録画ファイル用タグ（日時・放送局・解像度等）を除去
  let changed = true;
  while (changed) {
    changed = false;
    const next = s
      .replace(/^\[\s*(?:20\d{6}|\d{6})(?:[-_]\d{4,6})?\s*\]\s*/, "")
      .replace(/^(?:20\d{6}|\d{6})[-_]\d{4,6}[-_\s]+/, "")
      .replace(
        /^\[\s*(?:BS\d+|CS\d*|TOKYO\s*MX\d*|AT-X|NHK[^\]]*|テレビ[^\]]*|TBS\d*|フジテレビ[^\]]*|日テレ[^\]]*|テレ朝[^\]]*|MBS[^\]]*|ABC[^\]]*|CBC[^\]]*|関西テレビ[^\]]*|BS日テレ|BS朝日|BS-TBS|BSテレ東|BSフジ|BS11|BS松竹東急|WOWOW[^\]]*|\d{3,4}x\d{3,4}|1080p|720p|AAC|HEVC|H\.?264)\s*\]\s*/i,
        "",
      );
    if (next !== s) {
      s = next;
      changed = true;
    }
  }

  // 末尾の放送局・品質タグを除去
  s = s.replace(
    /\s*[(（[]\s*(?:BS11|BS日テレ|BS朝日|BS-TBS|BSテレ東|BSフジ|TOKYO\s*MX\d*|AT-X|NHK[^)）\]]*|MBS|TBS|テレビ東京|フジテレビ|\d{3,4}x\d{3,4}|1080p)\s*[)）\]]\s*$/i,
    "",
  );

  return { cleaned: s.trim(), dateHint };
}

const MARKER_TOKEN =
  "新|終|再|字|二|多|解|デ|吹|生|無|無料|映|SS|B|S|HV|HD|4K|字幕|二か国語|解説|データ|新番組|最終回|初回|再放送";

export function stripBroadcastMarkers(input: string): string {
  let s = foldText(input);
  s = s.replace(/[\u{1F100}-\u{1F2FF}\u3244-\u324F\u3280-\u32FF]/gu, " ");

  const bracketRe = new RegExp(
    `(?:\\[(?:${MARKER_TOKEN})\\]|\\((?:${MARKER_TOKEN})\\)|【(?:${MARKER_TOKEN})】|<(?:${MARKER_TOKEN})>|＜(?:${MARKER_TOKEN})＞)`,
    "gi",
  );
  s = s.replace(bracketRe, " ");

  // 「アニメ「作品名」#01」のような枠名ラッパーを展開
  const wrapped = /^(?:TVアニメ|テレビアニメ|アニメ|深夜アニメ|日5|ノイタミナ|アニメイズム)\s*「([^」]+)」(.*)$/i.exec(
    s.trim(),
  );
  if (wrapped) {
    s = `${wrapped[1]} ${wrapped[2] ?? ""}`;
  } else {
    s = s.replace(/^(?:TVアニメ|テレビアニメ|アニメ)\s+(?=\S)/i, "");
  }

  return s.replace(/\s+/g, " ").trim();
}

export interface ParsedEpisodeInfo {
  episodeNumber: number | null;
  episodeText: string | null;
  subtitle: string | null;
  beforeEpisode: string;
}

const EPISODE_PATTERNS: RegExp[] = [
  // 第12話 / 第二十四話 / 第12.5話 / 第1幕 / 第1章 / 第1羽 / 第1夜 / 第1回
  /第\s*([0-9]{1,4}(?:\.[0-9]+)?|[〇零一二三四五六七八九十百壱弐参]{1,6})\s*(?:話|回|幕|章|羽|夜|戦|節|編|篇|弾|局|首|皿|歩|頁|号|巻)/i,
  // #12 / #01 / EP.12 / Episode 12 / SCORE 12
  /(?:^|[\s\-/・])(?:#|ep\.?\s*|episode\.?\s*)([0-9]{1,4}(?:\.[0-9]+)?)(?=$|[\s「『【(（\-:：/])/i,
  // 12話 (前に「全」がないもの)
  /(?:^|[\s\-/・])(?<!全)([0-9]{1,4}(?:\.[0-9]+)?)\s*話(?=$|[\s「『【(（\-:：/])/,
  // NHK形式: 作品名 (12)「サブタイトル」
  /\((\d{1,3})\)(?=\s*(?:「|『|$))/,
];

export function extractEpisodeFromText(cleanedText: string): ParsedEpisodeInfo {
  const s = foldText(cleanedText);

  for (const re of EPISODE_PATTERNS) {
    const m = re.exec(s);
    if (!m) continue;
    const rawNum = m[1];
    const num = parseKanjiNumber(rawNum);
    if (num === null) continue;

    const matchStart = m.index + (m[0].startsWith(" ") || m[0].startsWith("-") ? 1 : 0);
    const before = s.slice(0, matchStart).replace(/[\s\-:：/・▽◆◇]+$/, "").trim();
    const after = s.slice(m.index + m[0].length).trim();
    const tokenText = m[0].trim().replace(/^[-/・]\s*/, "");

    let subtitle: string | null = null;
    const bracketSub = /^[「『]([^」』]+)[」』]/.exec(after);
    if (bracketSub) {
      subtitle = bracketSub[1].trim() || null;
    } else if (after) {
      const plainSub = after
        .replace(/^[\-:：〜・\s]+/, "")
        .split(/[▽▼◆◇]/)[0]
        .trim();
      if (plainSub && plainSub.length <= 60) {
        subtitle = plainSub;
      }
    }

    return {
      episodeNumber: num,
      episodeText: tokenText,
      subtitle,
      beforeEpisode: before,
    };
  }

  // 話数表記がなく「作品名「サブタイトル」」のみの場合
  const subOnly = /^(.+?)\s*「([^」]+)」\s*$/.exec(s);
  if (subOnly && subOnly[1].trim().length >= 2) {
    return {
      episodeNumber: null,
      episodeText: null,
      subtitle: subOnly[2].trim() || null,
      beforeEpisode: subOnly[1].replace(/[\s\-:：/・]+$/, "").trim(),
    };
  }

  return {
    episodeNumber: null,
    episodeText: null,
    subtitle: null,
    beforeEpisode: s,
  };
}

const ROMAN_SEASON: Record<string, number> = {
  II: 2,
  III: 3,
  IV: 4,
  V: 5,
  VI: 6,
  "Ⅱ": 2,
  "Ⅲ": 3,
  "Ⅳ": 4,
  "Ⅴ": 5,
  "Ⅵ": 6,
};

export function extractSeasonInfo(seriesTitle: string): {
  seasonNumber: number | null;
  baseTitle: string;
} {
  const s = foldText(seriesTitle);

  const patterns: Array<{ re: RegExp; parse: (m: RegExpExecArray) => number | null }> = [
    {
      re: /[\s　]*第\s*([0-9]+|[二三四五六七八九])\s*期.*$/i,
      parse: (m) => parseKanjiNumber(m[1]),
    },
    {
      re: /[\s　]+(?:Season\s*([0-9]+)|([0-9]+)(?:st|nd|rd|th)\s*Season).*$/i,
      parse: (m) => Number(m[1] ?? m[2]),
    },
    {
      re: /[\s　]+(II|III|IV|V|VI|Ⅱ|Ⅲ|Ⅳ|Ⅴ|Ⅵ)$/,
      parse: (m) => ROMAN_SEASON[m[1]] ?? null,
    },
  ];

  for (const { re, parse } of patterns) {
    const m = re.exec(s);
    if (m && m.index > 0) {
      const seasonNumber = parse(m);
      const baseTitle = s.slice(0, m.index).replace(/[\s\-:：〜]+$/, "").trim();
      return {
        seasonNumber: seasonNumber && seasonNumber >= 1 ? seasonNumber : null,
        baseTitle: baseTitle || s,
      };
    }
  }

  // 「第2クール」「Part 2」は期番号にはせず、ベースタイトル抽出のみ行う
  const courMatch = /[\s　]+(?:第\s*[0-9]+\s*クール|Part\s*[0-9]+).*$/i.exec(s);
  if (courMatch && courMatch.index > 0) {
    return {
      seasonNumber: null,
      baseTitle: s.slice(0, courMatch.index).replace(/[\s\-:：〜]+$/, "").trim() || s,
    };
  }

  return { seasonNumber: null, baseTitle: s };
}

/**
 * 作品名やサブタイトルの照合用キー。空白・記号を除去し小文字化する。
 */
export function normalizeCompareKey(text: string): string {
  return foldText(text)
    .toLowerCase()
    .replace(/[\s\-_:：・/／〜~「」『』【】[\]()（）<>＜＞!！?？,，.。'’"”―—…★☆♪♡♥]+/g, "");
}

function buildSearchQueries(seriesTitle: string, baseTitle: string): string[] {
  const candidates: string[] = [];
  const push = (q: string) => {
    const trimmed = q.replace(/\s+/g, " ").trim();
    if (trimmed.length < 1) return;
    if (!candidates.includes(trimmed)) {
      candidates.push(trimmed);
    }
  };

  push(seriesTitle);
  push(baseTitle);

  // 括弧内の読み仮名や装飾記号を除いた検索語（例: 【推しの子】 -> 推しの子、GQuuuuuuX(ジークアクス) -> GQuuuuuuX）
  const stripped = baseTitle
    .replace(/[【】「」『』]/g, " ")
    .replace(/\([^)]{1,20}\)/g, " ")
    .replace(/[―—\-〜:：]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  push(stripped);

  // スペースや記号で区切られた先頭コアキーワード（副題違い対策）
  const firstSegment = stripped.split(" ")[0]?.trim() ?? "";
  if (firstSegment.length >= 3) {
    push(firstSegment);
  }

  return candidates.slice(0, 3);
}

/**
 * marin の再生状態・EPG情報・ファイル名から Annict 照合用の作品・話数コンテキストを抽出する。
 */
export function extractMediaContext(input: MediaContextInput): ExtractedMediaContext {
  const rawSourceTitle =
    input.program?.name?.trim() ||
    input.stateTitle?.trim() ||
    input.source?.trim() ||
    "";

  const isFileLike = !input.program && (input.mode === "file" || input.mode === "recorded");
  const { cleaned: fileCleaned, dateHint } = stripFileMetadata(rawSourceTitle, isFileLike);
  const markerCleaned = stripBroadcastMarkers(fileCleaned);
  const fromTitle = extractEpisodeFromText(markerCleaned);

  // シリーズ名の決定: enricher -> 自前抽出 -> Marin.normalizeTitle の優先順で統合
  let seriesTitle =
    input.enrichment?.work?.trim() ||
    fromTitle.beforeEpisode ||
    input.normalized?.series?.trim() ||
    markerCleaned;
  seriesTitle = stripBroadcastMarkers(seriesTitle);

  let episodeNumber = fromTitle.episodeNumber;
  let episodeText = fromTitle.episodeText;
  let subtitle = input.enrichment?.subtitle?.trim() || fromTitle.subtitle;

  // enrichment.episode または normalized.episode からの補完
  for (const extraEp of [input.enrichment?.episode, input.normalized?.episode]) {
    if (!extraEp) continue;
    const parsed = extractEpisodeFromText(extraEp);
    if (episodeNumber === null && parsed.episodeNumber !== null) {
      episodeNumber = parsed.episodeNumber;
      episodeText = parsed.episodeText ?? extraEp.trim();
    }
    if (!subtitle && parsed.subtitle) {
      subtitle = parsed.subtitle;
    }
  }

  // EPG タイトルに話数がない場合、番組概要 (description / extended) から話数・サブタイトルを補完
  if (episodeNumber === null && input.program) {
    const descSources: string[] = [];
    if (input.program.description) descSources.push(input.program.description);
    if (input.program.extended) {
      for (const val of Object.values(input.program.extended)) {
        if (val) descSources.push(val);
      }
    }
    for (const desc of descSources) {
      const firstLine = desc.split(/\r?\n/)[0] ?? desc;
      const parsed = extractEpisodeFromText(firstLine);
      if (parsed.episodeNumber !== null) {
        episodeNumber = parsed.episodeNumber;
        episodeText = parsed.episodeText;
        if (!subtitle && parsed.subtitle) {
          subtitle = parsed.subtitle;
        }
        break;
      }
    }
  }

  const { seasonNumber, baseTitle } = extractSeasonInfo(seriesTitle);
  const { year: broadcastYear, season: broadcastSeason } = parseBroadcastPeriod(
    input.program?.startAt,
    dateHint,
  );
  const seriesKey = normalizeCompareKey(seriesTitle) || foldText(seriesTitle).toLowerCase();
  const searchQueries = buildSearchQueries(seriesTitle, baseTitle);

  return {
    rawTitle: rawSourceTitle,
    seriesTitle,
    baseTitle,
    seriesKey,
    searchQueries,
    seasonNumber,
    episodeNumber,
    episodeText,
    subtitle: subtitle || null,
    broadcastYear,
    broadcastSeason,
  };
}
