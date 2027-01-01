import type { UpdateWorkStatusMode } from "./settings";
import {
  extractEpisodeFromText,
  extractSeasonInfo,
  normalizeCompareKey,
  parseKanjiNumber,
  type AnnictSeasonName,
  type ExtractedMediaContext,
} from "./title";

export const ANNICT_GRAPHQL_ENDPOINT = "https://api.annict.com/graphql";

export type AnnictStatusState =
  | "WANNA_WATCH"
  | "WATCHING"
  | "WATCHED"
  | "ON_HOLD"
  | "STOP_WATCHING"
  | "NO_STATE";

export type AnnictRatingState = "GREAT" | "GOOD" | "AVERAGE" | "BAD";

export const RATING_OPTIONS: Array<{ value: AnnictRatingState; label: string }> = [
  { value: "BAD", label: "良くない" },
  { value: "AVERAGE", label: "普通" },
  { value: "GOOD", label: "良い" },
  { value: "GREAT", label: "とても良い" },
];

export interface AnnictViewer {
  username: string;
  name: string;
}

export interface AnnictEpisode {
  id: string;
  annictId: number;
  number: number | null;
  numberText: string | null;
  sortNumber: number;
  title: string | null;
  viewerDidTrack: boolean;
}

export interface AnnictWork {
  id: string;
  annictId: number;
  title: string;
  titleKana: string | null;
  seasonYear: number | null;
  seasonName: AnnictSeasonName | null;
  watchersCount: number;
  episodesCount: number;
  noEpisodes: boolean;
  viewerStatusState: AnnictStatusState | null;
  episodes: AnnictEpisode[];
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class AnnictApiError extends Error {
  public readonly status: number | null;
  public readonly isAuthError: boolean;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "AnnictApiError";
    this.status = status;
    this.isAuthError = status === 401 || status === 403;
  }
}

interface GraphQLResponse<T> {
  data?: T;
  errors?: Array<{ message?: string }>;
}

async function callAnnictGraphQL<T>(
  token: string,
  query: string,
  variables: Record<string, unknown>,
  fetchFn: FetchLike = fetch,
): Promise<T> {
  const cleanToken = token.trim();
  if (!cleanToken) {
    throw new AnnictApiError("Annict のアクセストークンが設定されていません。", 401);
  }

  let res: Response;
  try {
    res = await fetchFn(ANNICT_GRAPHQL_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cleanToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ query, variables }),
    });
  } catch (e: unknown) {
    throw new AnnictApiError(
      `Annict API へ接続できませんでした: ${e instanceof Error ? e.message : String(e)}`,
      null,
    );
  }

  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new AnnictApiError(
        "Annict の認証に失敗しました。再度 OAuth ログインを行ってください。",
        res.status,
      );
    }
    throw new AnnictApiError(`Annict API エラー (HTTP ${res.status})`, res.status);
  }

  const payload = (await res.json()) as GraphQLResponse<T>;
  if (payload.errors && payload.errors.length > 0) {
    const msg = payload.errors.map((err) => err.message || "不明なエラー").join("; ");
    throw new AnnictApiError(`Annict GraphQL エラー: ${msg}`, res.status);
  }
  if (!payload.data) {
    throw new AnnictApiError("Annict API から空のレスポンスが返されました。", res.status);
  }
  return payload.data;
}

const VIEWER_QUERY = `
query ViewerInfo {
  viewer {
    username
    name
  }
}
`;

export async function fetchViewer(
  token: string,
  fetchFn: FetchLike = fetch,
): Promise<AnnictViewer> {
  const data = await callAnnictGraphQL<{ viewer: AnnictViewer | null }>(
    token,
    VIEWER_QUERY,
    {},
    fetchFn,
  );
  if (!data.viewer) {
    throw new AnnictApiError("Annict のユーザー情報を取得できませんでした。", 401);
  }
  return data.viewer;
}

const WORK_FIELDS_FRAGMENT = `
fragment WorkFields on Work {
  id
  annictId
  title
  titleKana
  seasonYear
  seasonName
  watchersCount
  episodesCount
  noEpisodes
  viewerStatusState
  episodes(orderBy: { field: SORT_NUMBER, direction: DESC }, first: 100) {
    nodes {
      id
      annictId
      number
      numberText
      sortNumber
      title
      viewerDidTrack
    }
  }
}
`;

const SEARCH_WORKS_QUERY = `
${WORK_FIELDS_FRAGMENT}
query SearchWorks(
  $pinnedIds: [Int!]
  $hasPinned: Boolean!
  $q0: [String!]
  $hasQ0: Boolean!
  $q1: [String!]
  $hasQ1: Boolean!
  $q2: [String!]
  $hasQ2: Boolean!
) {
  pinned: searchWorks(annictIds: $pinnedIds, first: 1) @include(if: $hasPinned) {
    nodes {
      ...WorkFields
    }
  }
  s0: searchWorks(titles: $q0, orderBy: { field: WATCHERS_COUNT, direction: DESC }, first: 12) @include(if: $hasQ0) {
    nodes {
      ...WorkFields
    }
  }
  s1: searchWorks(titles: $q1, orderBy: { field: WATCHERS_COUNT, direction: DESC }, first: 12) @include(if: $hasQ1) {
    nodes {
      ...WorkFields
    }
  }
  s2: searchWorks(titles: $q2, orderBy: { field: WATCHERS_COUNT, direction: DESC }, first: 10) @include(if: $hasQ2) {
    nodes {
      ...WorkFields
    }
  }
}
`;

const WORK_EPISODES_ASC_QUERY = `
query FetchEarlyEpisodes($annictIds: [Int!]) {
  searchWorks(annictIds: $annictIds, first: 1) {
    nodes {
      annictId
      episodes(orderBy: { field: SORT_NUMBER, direction: ASC }, first: 100) {
        nodes {
          id
          annictId
          number
          numberText
          sortNumber
          title
          viewerDidTrack
        }
      }
    }
  }
}
`;

interface RawWorkNode {
  id: string;
  annictId: number;
  title: string;
  titleKana?: string | null;
  seasonYear?: number | null;
  seasonName?: AnnictSeasonName | null;
  watchersCount?: number | null;
  episodesCount?: number | null;
  noEpisodes?: boolean | null;
  viewerStatusState?: AnnictStatusState | null;
  episodes?: {
    nodes?: Array<AnnictEpisode | null> | null;
  } | null;
}

function normalizeWorkNode(raw: RawWorkNode): AnnictWork {
  const episodes: AnnictEpisode[] = [];
  const seenEp = new Set<number>();
  for (const ep of raw.episodes?.nodes ?? []) {
    if (!ep || seenEp.has(ep.annictId)) continue;
    seenEp.add(ep.annictId);
    episodes.push({
      id: ep.id,
      annictId: ep.annictId,
      number: typeof ep.number === "number" ? ep.number : null,
      numberText: ep.numberText ?? null,
      sortNumber: typeof ep.sortNumber === "number" ? ep.sortNumber : 0,
      title: ep.title ?? null,
      viewerDidTrack: Boolean(ep.viewerDidTrack),
    });
  }
  episodes.sort((a, b) => a.sortNumber - b.sortNumber);

  return {
    id: raw.id,
    annictId: raw.annictId,
    title: raw.title,
    titleKana: raw.titleKana ?? null,
    seasonYear: typeof raw.seasonYear === "number" ? raw.seasonYear : null,
    seasonName: raw.seasonName ?? null,
    watchersCount: typeof raw.watchersCount === "number" ? raw.watchersCount : 0,
    episodesCount: typeof raw.episodesCount === "number" ? raw.episodesCount : episodes.length,
    noEpisodes: Boolean(raw.noEpisodes),
    viewerStatusState: raw.viewerStatusState ?? null,
    episodes,
  };
}

export async function searchAnnictWorks(
  token: string,
  queries: string[],
  pinnedAnnictId?: number | null,
  fetchFn: FetchLike = fetch,
): Promise<AnnictWork[]> {
  const cleanQueries = queries.map((q) => q.trim()).filter((q) => q.length > 0);
  const hasPinned = typeof pinnedAnnictId === "number" && Number.isFinite(pinnedAnnictId);

  if (!hasPinned && cleanQueries.length === 0) {
    return [];
  }

  const variables = {
    pinnedIds: hasPinned ? [pinnedAnnictId] : [],
    hasPinned,
    q0: cleanQueries[0] ? [cleanQueries[0]] : [],
    hasQ0: Boolean(cleanQueries[0]),
    q1: cleanQueries[1] ? [cleanQueries[1]] : [],
    hasQ1: Boolean(cleanQueries[1]),
    q2: cleanQueries[2] ? [cleanQueries[2]] : [],
    hasQ2: Boolean(cleanQueries[2]),
  };

  type SearchConnection = { nodes?: Array<RawWorkNode | null> | null } | null;
  const data = await callAnnictGraphQL<{
    pinned?: SearchConnection;
    s0?: SearchConnection;
    s1?: SearchConnection;
    s2?: SearchConnection;
  }>(token, SEARCH_WORKS_QUERY, variables, fetchFn);

  const merged: AnnictWork[] = [];
  const seen = new Set<number>();

  for (const bucket of [data.pinned, data.s0, data.s1, data.s2]) {
    for (const node of bucket?.nodes ?? []) {
      if (!node || seen.has(node.annictId)) continue;
      seen.add(node.annictId);
      merged.push(normalizeWorkNode(node));
    }
  }

  return merged;
}

export async function fetchEarlyWorkEpisodes(
  token: string,
  workAnnictId: number,
  fetchFn: FetchLike = fetch,
): Promise<AnnictEpisode[]> {
  const data = await callAnnictGraphQL<{
    searchWorks?: {
      nodes?: Array<{
        annictId: number;
        episodes?: { nodes?: Array<AnnictEpisode | null> | null } | null;
      } | null> | null;
    } | null;
  }>(token, WORK_EPISODES_ASC_QUERY, { annictIds: [workAnnictId] }, fetchFn);

  const node = data.searchWorks?.nodes?.[0];
  if (!node?.episodes?.nodes) return [];
  return node.episodes.nodes.filter((ep): ep is AnnictEpisode => ep !== null);
}

export function resolveAnnictEpisodeNumber(ep: AnnictEpisode): number | null {
  if (typeof ep.number === "number" && Number.isFinite(ep.number)) {
    return ep.number;
  }
  if (!ep.numberText) return null;
  const text = ep.numberText.trim();
  const parsed = extractEpisodeFromText(text);
  if (parsed.episodeNumber !== null) return parsed.episodeNumber;

  const numMatch = /([0-9]+(?:\.[0-9]+)?)/.exec(text);
  if (numMatch) {
    const val = Number(numMatch[1]);
    return Number.isFinite(val) ? val : null;
  }
  const kanjiMatch = /([〇零一二三四五六七八九十百壱弐参]+)/.exec(text);
  if (kanjiMatch) {
    return parseKanjiNumber(kanjiMatch[1]);
  }
  return null;
}

export type EpisodeMatchKind = "number" | "subtitle" | "single" | "none";

export interface EpisodeMatchResult {
  episode: AnnictEpisode | null;
  matchKind: EpisodeMatchKind;
  subtitleMatched: boolean;
}

export function matchEpisodeInWork(
  work: AnnictWork,
  context: Pick<ExtractedMediaContext, "episodeNumber" | "subtitle">,
): EpisodeMatchResult {
  const subKey = context.subtitle ? normalizeCompareKey(context.subtitle) : "";

  if (context.episodeNumber !== null) {
    const numCandidates = work.episodes.filter((ep) => {
      const n = resolveAnnictEpisodeNumber(ep);
      return n !== null && Math.abs(n - context.episodeNumber!) < 1e-6;
    });
    if (numCandidates.length > 0) {
      if (subKey.length >= 2) {
        const withSub = numCandidates.find(
          (ep) => ep.title && normalizeCompareKey(ep.title) === subKey,
        );
        if (withSub) {
          return { episode: withSub, matchKind: "number", subtitleMatched: true };
        }
      }
      return {
        episode: numCandidates[0],
        matchKind: "number",
        subtitleMatched: Boolean(
          subKey.length >= 2 &&
            numCandidates[0].title &&
            normalizeCompareKey(numCandidates[0].title) === subKey,
        ),
      };
    }
  }

  // 通算話数と期別話数のズレ（例: 第2期 #25 vs #01）や話数なし番組をサブタイトル一致で解決
  if (subKey.length >= 2) {
    const exactSub = work.episodes.filter(
      (ep) => ep.title && normalizeCompareKey(ep.title) === subKey,
    );
    if (exactSub.length === 1) {
      return { episode: exactSub[0], matchKind: "subtitle", subtitleMatched: true };
    }
    if (subKey.length >= 5) {
      const partialSub = work.episodes.filter((ep) => {
        if (!ep.title) return false;
        const epKey = normalizeCompareKey(ep.title);
        return epKey.length >= 5 && (epKey.includes(subKey) || subKey.includes(epKey));
      });
      if (partialSub.length === 1) {
        return { episode: partialSub[0], matchKind: "subtitle", subtitleMatched: true };
      }
    }
  }

  if (context.episodeNumber === null && work.episodes.length === 1) {
    return { episode: work.episodes[0], matchKind: "single", subtitleMatched: false };
  }

  return { episode: null, matchKind: "none", subtitleMatched: false };
}

const SEASON_INDEX: Record<AnnictSeasonName, number> = {
  WINTER: 0,
  SPRING: 1,
  SUMMER: 2,
  AUTUMN: 3,
};

function quarterDistance(
  y1: number,
  s1: AnnictSeasonName,
  y2: number,
  s2: AnnictSeasonName,
): number {
  return (y1 - y2) * 4 + (SEASON_INDEX[s1] - SEASON_INDEX[s2]);
}

export interface RankedWorkMatch {
  work: AnnictWork;
  score: number;
  episodeMatch: EpisodeMatchResult;
}

export function scoreWorkMatch(
  work: AnnictWork,
  context: ExtractedMediaContext,
  pinnedWorkAnnictId?: number | null,
): RankedWorkMatch {
  const episodeMatch = matchEpisodeInWork(work, context);

  if (pinnedWorkAnnictId != null && work.annictId === pinnedWorkAnnictId) {
    return { work, score: 100_000, episodeMatch };
  }

  const seriesKey = normalizeCompareKey(context.seriesTitle);
  const baseKey = normalizeCompareKey(context.baseTitle);
  const workKey = normalizeCompareKey(work.title);
  const { seasonNumber: workSeason, baseTitle: workBase } = extractSeasonInfo(work.title);
  const workBaseKey = normalizeCompareKey(workBase);

  let score = 0;

  if (seriesKey && workKey === seriesKey) {
    score += 125;
  } else if (baseKey.length >= 2 && workBaseKey === baseKey) {
    score += 95;
  } else if (
    seriesKey.length >= 3 &&
    workKey.length >= 3 &&
    (workKey.startsWith(seriesKey) || seriesKey.startsWith(workKey))
  ) {
    const ratio = Math.min(seriesKey.length, workKey.length) / Math.max(seriesKey.length, workKey.length);
    score += Math.round(50 + 35 * ratio);
  } else if (
    baseKey.length >= 3 &&
    workKey.length >= 3 &&
    (workKey.includes(baseKey) || baseKey.includes(workKey))
  ) {
    score += 45;
  } else {
    score -= 40;
  }

  // 期（Season）の一致判定
  if (context.seasonNumber !== null) {
    if (workSeason === context.seasonNumber) {
      score += 55;
    } else if (workSeason !== null && workSeason !== context.seasonNumber) {
      score -= 60;
    } else if (context.seasonNumber >= 2) {
      score -= 20;
    }
  } else {
    if (workSeason === null || workSeason === 1) {
      score += 20;
    } else if (workSeason >= 2) {
      score -= 25;
    }
  }

  // 放送年・クールの近さ（2クール連続放送も考慮）
  if (
    context.broadcastYear !== null &&
    context.broadcastSeason !== null &&
    work.seasonYear !== null &&
    work.seasonName !== null
  ) {
    const diff = quarterDistance(
      context.broadcastYear,
      context.broadcastSeason,
      work.seasonYear,
      work.seasonName,
    );
    if (diff === 0) {
      score += 38;
    } else if (diff === 1) {
      score += 24;
    } else if (diff === 2) {
      score += 10;
    } else if (Math.abs(diff) > 6) {
      score -= 10;
    }
  } else if (context.broadcastYear !== null && work.seasonYear === context.broadcastYear) {
    score += 15;
  }

  // ユーザーの視聴ステータスによる優先度
  if (work.viewerStatusState === "WATCHING") {
    score += 32;
  } else if (work.viewerStatusState === "WANNA_WATCH") {
    score += 14;
  } else if (work.viewerStatusState === "STOP_WATCHING") {
    score -= 12;
  }

  // エピソード一致ボーナス
  if (episodeMatch.matchKind === "number") {
    score += 35;
    if (episodeMatch.subtitleMatched) {
      score += 25;
    }
  } else if (episodeMatch.matchKind === "subtitle") {
    score += 50;
  } else if (episodeMatch.matchKind === "single") {
    score += 15;
  } else if (work.noEpisodes) {
    score -= 15;
  }

  score += Math.min(10, Math.log10(Math.max(1, work.watchersCount + 1)) * 2.5);

  return { work, score, episodeMatch };
}

export interface ProgramResolutionResult {
  candidates: AnnictWork[];
  matchedWork: AnnictWork | null;
  matchedEpisode: AnnictEpisode | null;
  matchKind: EpisodeMatchKind;
}

export function matchWorkAndEpisode(
  context: ExtractedMediaContext,
  works: AnnictWork[],
  pinnedWorkAnnictId?: number | null,
): ProgramResolutionResult {
  if (works.length === 0) {
    return {
      candidates: [],
      matchedWork: null,
      matchedEpisode: null,
      matchKind: "none",
    };
  }

  const ranked = works
    .map((w) => scoreWorkMatch(w, context, pinnedWorkAnnictId))
    .sort((a, b) => b.score - a.score);

  const best = ranked[0];
  if (!best || (pinnedWorkAnnictId == null && best.score < 20)) {
    return {
      candidates: ranked.map((r) => r.work),
      matchedWork: null,
      matchedEpisode: null,
      matchKind: "none",
    };
  }

  return {
    candidates: ranked.map((r) => r.work),
    matchedWork: best.work,
    matchedEpisode: best.episodeMatch.episode,
    matchKind: best.episodeMatch.matchKind,
  };
}

export async function resolveProgramOnAnnict(
  token: string,
  context: ExtractedMediaContext,
  pinnedWorkAnnictId?: number | null,
  fetchFn: FetchLike = fetch,
): Promise<ProgramResolutionResult> {
  const works = await searchAnnictWorks(token, context.searchQueries, pinnedWorkAnnictId, fetchFn);
  const initial = matchWorkAndEpisode(context, works, pinnedWorkAnnictId);

  // 100話超の作品で最新100話側に該当話数がなかった場合、先頭100話を追加取得して再照合する
  if (
    initial.matchedWork &&
    !initial.matchedEpisode &&
    context.episodeNumber !== null &&
    initial.matchedWork.episodesCount > 100
  ) {
    const early = await fetchEarlyWorkEpisodes(token, initial.matchedWork.annictId, fetchFn);
    if (early.length > 0) {
      const seen = new Set(initial.matchedWork.episodes.map((e) => e.annictId));
      const combined = [...initial.matchedWork.episodes];
      for (const ep of early) {
        if (!seen.has(ep.annictId)) {
          seen.add(ep.annictId);
          combined.push(ep);
        }
      }
      combined.sort((a, b) => a.sortNumber - b.sortNumber);
      const updatedWork: AnnictWork = { ...initial.matchedWork, episodes: combined };
      const updatedWorks = initial.candidates.map((w) =>
        w.annictId === updatedWork.annictId ? updatedWork : w,
      );
      return matchWorkAndEpisode(context, updatedWorks, pinnedWorkAnnictId);
    }
  }

  return initial;
}

const CREATE_RECORD_MUTATION = `
mutation CreateEpisodeRecord($input: CreateRecordInput!) {
  createRecord(input: $input) {
    clientMutationId
    record {
      id
    }
  }
}
`;

const UPDATE_STATUS_MUTATION = `
mutation UpdateWorkStatus($input: UpdateStatusInput!) {
  updateStatus(input: $input) {
    clientMutationId
  }
}
`;

export function shouldUpdateWorkStatus(
  currentStatus: AnnictStatusState | null | undefined,
  mode: UpdateWorkStatusMode,
): boolean {
  if (mode === "none") return false;
  if (mode === "untracked_or_wanna") {
    return !currentStatus || currentStatus === "NO_STATE" || currentStatus === "WANNA_WATCH";
  }
  return currentStatus !== "WATCHING" && currentStatus !== "WATCHED";
}

export interface RecordEpisodeOptions {
  token: string;
  work: AnnictWork;
  episode: AnnictEpisode;
  comment?: string | null;
  ratingState?: AnnictRatingState | null;
  updateWorkStatusMode: UpdateWorkStatusMode;
  fetchFn?: FetchLike;
}

export interface RecordEpisodeResult {
  recordId: string;
  workStatusUpdated: boolean;
  statusUpdateError: string | null;
}

export async function recordEpisodeOnAnnict(
  options: RecordEpisodeOptions,
): Promise<RecordEpisodeResult> {
  const fetchFn = options.fetchFn ?? fetch;
  const input: Record<string, unknown> = {
    episodeId: options.episode.id,
  };
  const cleanComment = options.comment?.trim();
  if (cleanComment) {
    input.comment = cleanComment;
  }
  if (options.ratingState) {
    input.ratingState = options.ratingState;
  }

  const data = await callAnnictGraphQL<{
    createRecord?: { record?: { id?: string | null } | null } | null;
  }>(options.token, CREATE_RECORD_MUTATION, { input }, fetchFn);

  const recordId = data.createRecord?.record?.id ?? "";
  if (!recordId) {
    throw new AnnictApiError("Annict での視聴記録作成に失敗しました。");
  }

  let workStatusUpdated = false;
  let statusUpdateError: string | null = null;

  if (shouldUpdateWorkStatus(options.work.viewerStatusState, options.updateWorkStatusMode)) {
    try {
      await callAnnictGraphQL(
        options.token,
        UPDATE_STATUS_MUTATION,
        {
          input: {
            workId: options.work.id,
            state: "WATCHING",
          },
        },
        fetchFn,
      );
      workStatusUpdated = true;
    } catch (e: unknown) {
      statusUpdateError = e instanceof Error ? e.message : String(e);
    }
  }

  return {
    recordId,
    workStatusUpdated,
    statusUpdateError,
  };
}

export function statusStateLabel(state: AnnictStatusState | null | undefined): string {
  switch (state) {
    case "WATCHING":
      return "見てる";
    case "WANNA_WATCH":
      return "見たい";
    case "WATCHED":
      return "見た";
    case "ON_HOLD":
      return "一時中断";
    case "STOP_WATCHING":
      return "視聴中止";
    default:
      return "未設定";
  }
}

export function seasonLabel(
  year: number | null | undefined,
  season: AnnictSeasonName | null | undefined,
): string {
  const sMap: Record<AnnictSeasonName, string> = {
    WINTER: "冬",
    SPRING: "春",
    SUMMER: "夏",
    AUTUMN: "秋",
  };
  if (year && season) return `${year}年${sMap[season]}`;
  if (year) return `${year}年`;
  return "";
}

export function formatEpisodeLabel(ep: AnnictEpisode): string {
  const numPart =
    ep.numberText?.trim() ||
    (ep.number !== null ? `第${ep.number}話` : "");
  const titlePart = ep.title?.trim() ?? "";
  if (numPart && titlePart) return `${numPart}「${titlePart}」`;
  if (numPart) return numPart;
  if (titlePart) return `「${titlePart}」`;
  return `Episode #${ep.annictId}`;
}
