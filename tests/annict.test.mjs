import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const HOST_MOCKS = {
  "@marin/host": "export const Marin = globalThis.__mockMarin;",
  nsh: `const call = (name) => (...args) => globalThis.__mockStorage[name](...args);
    export const Storage = { getItem: call("getItem"), setItem: call("setItem"), removeItem: call("removeItem") };`,
  "./oauth-client.generated":
    'export const BUILTIN_OAUTH_CLIENT_ID = "cid_1"; export const BUILTIN_OAUTH_CLIENT_SECRET = "sec_1";',
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (Object.hasOwn(HOST_MOCKS, specifier)) {
      const source = encodeURIComponent(HOST_MOCKS[specifier]);
      return { url: `data:text/javascript,${source}`, shortCircuit: true };
    }
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL &&
      !specifier.endsWith(".ts") &&
      !specifier.endsWith(".mjs")
    ) {
      const parentDir = dirname(fileURLToPath(context.parentURL));
      const candidate = resolve(parentDir, `${specifier}.ts`);
      if (existsSync(candidate)) {
        return nextResolve(pathToFileURL(candidate).href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

const { evaluateEligibility, readSettings } = await import("../plugins/annict/src/settings.ts");
const { extractMediaContext, parseKanjiNumber } = await import("../plugins/annict/src/title.ts");
const { WatchTracker, computeSessionKey, formatDurationClock } = await import(
  "../plugins/annict/src/tracker.ts"
);
const {
  matchWorkAndEpisode,
  recordEpisodeOnAnnict,
  resolveProgramOnAnnict,
  shouldUpdateWorkStatus,
} = await import("../plugins/annict/src/annict.ts");
const {
  buildAuthorizeUrl,
  cleanAuthorizationCode,
  exchangeOAuthCode,
  isOAuthClientConfigured,
  revokeOAuthToken,
} = await import("../plugins/annict/src/oauth.ts");
const { createEmptySnapshot, shouldResetDraft } = await import("../plugins/annict/src/bridge.ts");

function makeBaseState(overrides = {}) {
  return {
    mode: "live",
    title: "",
    paused: false,
    busy: false,
    failed: false,
    positionMs: null,
    durationMs: null,
    broadcastTimeMs: 1_775_000_000_000,
    timeshift: null,
    chapters: [],
    service: { name: "BS11", networkId: 4, serviceId: 211, channelType: "BS" },
    program: {
      name: "[新]葬送のフリーレン 第2期 #01「旅立ちの章」[字]",
      service: "BS11",
      description: "旅を続けるフリーレンたち。",
      extended: {},
      genres: ["アニメ／特撮", "国内アニメ"],
      startAt: "2026-01-16T23:00:00+09:00",
      durationMs: 1_800_000,
      networkId: 4,
      serviceId: 211,
      eventId: 1001,
      channelType: "BS",
    },
    enrichment: null,
    recording: null,
    capturing: false,
    capture: null,
    guide: null,
    source: null,
    volume: 1,
    muted: false,
    alwaysOnTop: false,
    ...overrides,
  };
}

describe("title & episode extraction", () => {
  it("parses EPG broadcast markers, season numbers, and #NN episode numbers", () => {
    const ctx = extractMediaContext({
      mode: "live",
      stateTitle: "[新]葬送のフリーレン 第2期 #01「旅立ちの章」[字]",
      program: makeBaseState().program,
    });
    assert.equal(ctx.seriesTitle, "葬送のフリーレン 第2期");
    assert.equal(ctx.baseTitle, "葬送のフリーレン");
    assert.equal(ctx.seasonNumber, 2);
    assert.equal(ctx.episodeNumber, 1);
    assert.equal(ctx.subtitle, "旅立ちの章");
    assert.equal(ctx.broadcastYear, 2026);
    assert.equal(ctx.broadcastSeason, "WINTER");
    assert.ok(ctx.searchQueries.includes("葬送のフリーレン 第2期"));
    assert.ok(ctx.searchQueries.includes("葬送のフリーレン"));
  });

  it("preserves title brackets like 【推しの子】 while parsing Kanji episode numbers", () => {
    assert.equal(parseKanjiNumber("二十四"), 24);
    assert.equal(parseKanjiNumber("百八"), 108);

    const ctx = extractMediaContext({
      mode: "recorded",
      stateTitle: "【推しの子】 第2期 第二十四話「願い」[字][終]",
      program: {
        name: "【推しの子】 第2期 第二十四話「願い」[字][終]",
        service: "TOKYO MX1",
        description: "",
        extended: {},
        genres: ["アニメ／特撮"],
        startAt: "2024-10-06T19:00:00+09:00",
        durationMs: 1_800_000,
      },
    });
    assert.equal(ctx.seriesTitle, "【推しの子】 第2期");
    assert.equal(ctx.baseTitle, "【推しの子】");
    assert.equal(ctx.seasonNumber, 2);
    assert.equal(ctx.episodeNumber, 24);
    assert.equal(ctx.subtitle, "願い");
    assert.ok(ctx.searchQueries.includes("推しの子"));
  });

  it("falls back to EPG description when episode number is omitted from program title", () => {
    const ctx = extractMediaContext({
      mode: "live",
      stateTitle: "チ。―地球の運動について―[字]",
      program: {
        name: "チ。―地球の運動について―[字]",
        service: "NHK総合1・東京",
        description: "第14話「感動」▽地動説の研究を引き継ぐ者たちの物語。",
        extended: {},
        genres: ["アニメ／特撮", "国内アニメ"],
        startAt: "2025-01-04T23:45:00+09:00",
        durationMs: 1_500_000,
      },
    });
    assert.equal(ctx.seriesTitle, "チ。―地球の運動について―");
    assert.equal(ctx.episodeNumber, 14);
    assert.equal(ctx.subtitle, "感動");
  });

  it("cleans recorded TS filenames with date/channel tags and no EPG metadata", () => {
    const ctx = extractMediaContext({
      mode: "file",
      stateTitle: "[20260405-2430][BS11] 薬屋のひとりごと Season 2 - 第37話 「猫猫と毛毛」 (1080p).ts",
      source: "/Videos/[20260405-2430][BS11] 薬屋のひとりごと Season 2 - 第37話 「猫猫と毛毛」 (1080p).ts",
      program: null,
    });
    assert.equal(ctx.seriesTitle, "薬屋のひとりごと Season 2");
    assert.equal(ctx.baseTitle, "薬屋のひとりごと");
    assert.equal(ctx.seasonNumber, 2);
    assert.equal(ctx.episodeNumber, 37);
    assert.equal(ctx.subtitle, "猫猫と毛毛");
    assert.equal(ctx.broadcastYear, 2026);
    assert.equal(ctx.broadcastSeason, "SPRING");
  });
});

describe("watch duration tracker (n% of broadcast duration)", () => {
  it("accumulates only active unpaused playback time and ignores large forward seeks", () => {
    const tracker = new WatchTracker();
    // 100秒の番組、しきい値 75% (= 75,000 ms)
    const mkFileState = (posMs, paused = false) =>
      makeBaseState({
        mode: "file",
        program: null,
        source: "/rec/ep01.ts",
        title: "サンプルアニメ 第01話.ts",
        durationMs: 100_000,
        positionMs: posMs,
        paused,
      });

    let snap = tracker.update(mkFileState(0), 75, 1_000);
    assert.equal(snap.watchedMs, 0);
    assert.equal(snap.justReachedThreshold, false);

    // 1秒ずつ30秒間通常再生 -> 30,000 ms (30%)
    for (let sec = 1; sec <= 30; sec++) {
      snap = tracker.update(mkFileState(sec * 1_000), 75, 1_000 + sec * 1_000);
    }
    assert.equal(snap.watchedMs, 30_000);
    assert.equal(Math.round(snap.progressPercent), 30);
    assert.equal(snap.thresholdReached, false);

    // 90秒地点へシーク（実時間は1秒のみ経過） -> シーク距離60秒は加算されず +1,000ms のみ
    snap = tracker.update(mkFileState(90_000), 75, 32_000);
    assert.equal(snap.watchedMs, 31_000);
    assert.equal(snap.thresholdReached, false);

    // 一時停止状態で20秒経過 -> 0ms 加算
    snap = tracker.update(mkFileState(90_000, true), 75, 32_500);
    snap = tracker.update(mkFileState(90_000, true), 75, 52_500);
    assert.equal(snap.watchedMs, 31_500);

    // 再生再開し、残り44秒を視聴 -> 合計 75,500ms (75.5%) で1回だけ justReachedThreshold が発火
    snap = tracker.update(mkFileState(90_100, false), 75, 53_000);
    let firedCount = 0;
    for (let sec = 1; sec <= 45; sec++) {
      snap = tracker.update(mkFileState(90_100 + sec * 1_000, false), 75, 53_000 + sec * 1_000);
      if (snap.justReachedThreshold) firedCount++;
    }
    assert.equal(firedCount, 1);
    assert.equal(snap.thresholdReached, true);
    assert.ok(snap.watchedMs >= 75_000);
    assert.equal(formatDurationClock(75_000), "01:15");
  });

  it("resets session cleanly when live EPG transitions to the next anime at :30", () => {
    const tracker = new WatchTracker();
    const progA = makeBaseState();
    const progB = makeBaseState({
      program: {
        ...progA.program,
        eventId: 1002,
        name: "次のアニメ #05[字]",
        startAt: "2026-01-16T23:30:00+09:00",
      },
    });
    assert.notEqual(computeSessionKey(progA), computeSessionKey(progB));

    tracker.update(progA, 75, 1_000);
    const s1 = tracker.update({ ...progA, broadcastTimeMs: 1_775_000_004_000 }, 75, 5_000);
    assert.equal(s1.watchedMs, 4_000);

    const s2 = tracker.update(progB, 75, 6_000);
    assert.equal(s2.sessionChanged, true);
    assert.equal(s2.watchedMs, 0);
  });

  it("stops counting when media clock stalls, restores saved session progress, and triggers when threshold is lowered", () => {
    const tracker = new WatchTracker();
    const mkState = (posMs) =>
      makeBaseState({
        mode: "recorded",
        program: null,
        source: "/rec/ep02.ts",
        title: "サンプルアニメ 第02話.ts",
        durationMs: 100_000,
        positionMs: posMs,
      });

    tracker.update(mkState(0), 80, 1_000);
    // 60秒間正常に進む -> 60,000 ms (60%)
    for (let sec = 1; sec <= 60; sec++) {
      tracker.update(mkState(sec * 1_000), 80, 1_000 + sec * 1_000);
    }
    // positionMs が 60_000 のまま凍結して10秒経過 -> STALL_TIMEOUT_MS (4.5s) 超過後は加算停止
    let stalledSnap;
    for (let sec = 1; sec <= 10; sec++) {
      stalledSnap = tracker.update(mkState(60_000), 80, 61_000 + sec * 1_000);
    }
    assert.ok(stalledSnap.watchedMs <= 64_500);

    // 進捗エクスポート -> 別インスタンスへ復元
    const saved = tracker.exportSavedProgress();
    const tracker2 = new WatchTracker();
    tracker2.restoreSavedProgress(saved);
    const resumed = tracker2.update(mkState(61_000), 80, 80_000);
    assert.equal(resumed.watchedMs, stalledSnap.watchedMs);
    assert.equal(resumed.thresholdReached, false);

    // 設定変更でしきい値を 80% -> 60% に下げた場合、即座に1回だけ発火
    const lowered = tracker2.evaluateThreshold(60);
    assert.equal(lowered.thresholdReached, true);
    assert.equal(lowered.justReachedThreshold, true);
    assert.equal(tracker2.evaluateThreshold(60).justReachedThreshold, false);
  });
});

describe("eligibility & Annict GraphQL matching / mutations", () => {
  it("filters out non-anime EPG genres when anime_only is true, while allowing local TS files without genres", () => {
    const settings = readSettings({ anime_only: true, playback_targets: "all" });
    const newsState = makeBaseState({
      program: { ...makeBaseState().program, genres: ["ニュース／報道"] },
    });
    assert.equal(evaluateEligibility(newsState, settings).eligible, false);

    const localTsState = makeBaseState({
      mode: "file",
      program: null,
      title: "アニメ第1話.ts",
    });
    assert.equal(evaluateEligibility(localTsState, settings).eligible, true);
  });

  it("selects Season 2 over Season 1 and resolves cumulative episode numbers by subtitle fallback", () => {
    const works = [
      {
        id: "Work-1",
        annictId: 101,
        title: "サンプルクエスト",
        titleKana: null,
        seasonYear: 2024,
        seasonName: "SPRING",
        watchersCount: 9000,
        episodesCount: 24,
        noEpisodes: false,
        viewerStatusState: "WATCHED",
        episodes: [
          {
            id: "Ep-1",
            annictId: 1001,
            number: 1,
            numberText: "第1話",
            sortNumber: 10,
            title: "はじまり",
            viewerDidTrack: true,
          },
        ],
      },
      {
        id: "Work-2",
        annictId: 202,
        title: "サンプルクエスト Season 2",
        titleKana: null,
        seasonYear: 2026,
        seasonName: "WINTER",
        watchersCount: 6500,
        episodesCount: 12,
        noEpisodes: false,
        viewerStatusState: "WATCHING",
        episodes: [
          {
            id: "Ep-25",
            annictId: 2001,
            number: null,
            numberText: "#01",
            sortNumber: 10,
            title: "新たな旅立ち",
            viewerDidTrack: false,
          },
        ],
      },
    ];

    // EPG側は「第2期 第25話「新たな旅立ち」」(通算話数) だが、Annict側は Season 2「#01 新たな旅立ち」の場合
    const ctx = extractMediaContext({
      mode: "live",
      stateTitle: "サンプルクエスト 第2期 第25話「新たな旅立ち」[字]",
      program: {
        name: "サンプルクエスト 第2期 第25話「新たな旅立ち」[字]",
        service: "BS11",
        description: "",
        extended: {},
        genres: ["アニメ／特撮"],
        startAt: "2026-01-10T24:00:00+09:00",
        durationMs: 1_800_000,
      },
    });

    const res = matchWorkAndEpisode(ctx, works);
    assert.equal(res.matchedWork?.annictId, 202);
    assert.equal(res.matchedEpisode?.annictId, 2001);
    assert.equal(res.matchKind, "subtitle");
  });

  it("executes searchWorks, createRecord, and conditional updateStatus against GraphQL endpoint", async () => {
    const calls = [];
    const mockFetch = async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, headers: init.headers, body });

      if (body.query.includes("query SearchWorks")) {
        return new Response(
          JSON.stringify({
            data: {
              s0: {
                nodes: [
                  {
                    id: "V29yay01MDA=",
                    annictId: 500,
                    title: "葬送のフリーレン 第2期",
                    seasonYear: 2026,
                    seasonName: "WINTER",
                    watchersCount: 5000,
                    episodesCount: 12,
                    noEpisodes: false,
                    viewerStatusState: "WANNA_WATCH",
                    episodes: {
                      nodes: [
                        {
                          id: "RXBpc29kZS05MDAx",
                          annictId: 9001,
                          number: null,
                          numberText: "第1話",
                          sortNumber: 1,
                          title: "旅立ちの章",
                          viewerDidTrack: false,
                        },
                      ],
                    },
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (body.query.includes("mutation CreateEpisodeRecord")) {
        return new Response(
          JSON.stringify({
            data: {
              createRecord: {
                clientMutationId: null,
                record: { id: "UmVjb3JkLTEyMw==" },
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (body.query.includes("mutation UpdateWorkStatus")) {
        return new Response(
          JSON.stringify({
            data: {
              updateStatus: { clientMutationId: null },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      throw new Error(`Unexpected query: ${body.query}`);
    };

    const ctx = extractMediaContext({
      mode: "live",
      stateTitle: "[新]葬送のフリーレン 第2期 #01「旅立ちの章」[字]",
      program: makeBaseState().program,
    });

    const resolved = await resolveProgramOnAnnict("test-token", ctx, null, mockFetch);
    assert.equal(resolved.matchedWork?.annictId, 500);
    assert.equal(resolved.matchedEpisode?.annictId, 9001);

    assert.equal(shouldUpdateWorkStatus("WANNA_WATCH", "untracked_or_wanna"), true);
    assert.equal(shouldUpdateWorkStatus("WATCHING", "untracked_or_wanna"), false);

    const rec = await recordEpisodeOnAnnict({
      token: "test-token",
      work: resolved.matchedWork,
      episode: resolved.matchedEpisode,
      comment: "良かった",
      ratingState: "GREAT",
      updateWorkStatusMode: "untracked_or_wanna",
      fetchFn: mockFetch,
    });

    assert.equal(rec.recordId, "UmVjb3JkLTEyMw==");
    assert.equal(rec.workStatusUpdated, true);
    assert.equal(calls.length, 3);
    assert.equal(calls[1].body.variables.input.episodeId, "RXBpc29kZS05MDAx");
    assert.equal(calls[1].body.variables.input.ratingState, "GREAT");
    assert.equal(calls[2].body.variables.input.workId, "V29yay01MDA=");
    assert.equal(calls[2].body.variables.input.state, "WATCHING");
  });

  it("honors pinned work IDs and fetches early episodes when episodesCount > 100", async () => {
    const mockFetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.query.includes("query SearchWorks")) {
        return new Response(
          JSON.stringify({
            data: {
              pinned: {
                nodes: [
                  {
                    id: "V29yay05OTk=",
                    annictId: 999,
                    title: "長編アニメシリーズ",
                    seasonYear: 2020,
                    seasonName: "SPRING",
                    watchersCount: 3000,
                    episodesCount: 150,
                    noEpisodes: false,
                    viewerStatusState: "WATCHING",
                    episodes: {
                      nodes: [
                        {
                          id: "RXBpc29kZS0xNTA=",
                          annictId: 8150,
                          number: 150,
                          numberText: "第150話",
                          sortNumber: 150,
                          title: "最新話",
                          viewerDidTrack: false,
                        },
                      ],
                    },
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (body.query.includes("query FetchEarlyEpisodes")) {
        return new Response(
          JSON.stringify({
            data: {
              searchWorks: {
                nodes: [
                  {
                    annictId: 999,
                    episodes: {
                      nodes: [
                        {
                          id: "RXBpc29kZS01",
                          annictId: 8005,
                          number: 5,
                          numberText: "第5話",
                          sortNumber: 5,
                          title: "序盤の冒険",
                          viewerDidTrack: false,
                        },
                      ],
                    },
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected query: ${body.query}`);
    };

    const ctx = extractMediaContext({
      mode: "recorded",
      stateTitle: "別表記タイトル 第5話",
      program: null,
    });
    const resolved = await resolveProgramOnAnnict("test-token", ctx, 999, mockFetch);
    assert.equal(resolved.matchedWork?.annictId, 999);
    assert.equal(resolved.matchedEpisode?.annictId, 8005);
  });
});

const OOB = "urn:ietf:wg:oauth:2.0:oob";
const CLIENT = { clientId: "cid_1", clientSecret: "sec_1" };

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function createAnnictOAuth() {
  const requests = [];
  return {
    requests,
    fetchFn: async (url, init) => {
      const params = Object.fromEntries(new URLSearchParams(init.body));
      requests.push({ url, headers: init.headers, params });
      if (url === "https://api.annict.com/oauth/revoke") return jsonResponse({});
      assert.equal(url, "https://api.annict.com/oauth/token");
      return params.code === "valid"
        ? jsonResponse({
            access_token: "tok_abc",
            token_type: "bearer",
            scope: "read write",
            created_at: 1700000000,
          })
        : jsonResponse({ error: "invalid_grant" }, 400);
    },
  };
}

describe("Annict OAuth (OOB authorization code flow)", () => {
  it("builds the authorize URL", () => {
    const url = new URL(buildAuthorizeUrl(CLIENT));
    assert.equal(url.origin + url.pathname, "https://api.annict.com/oauth/authorize");
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      client_id: "cid_1",
      response_type: "code",
      redirect_uri: OOB,
      scope: "read write",
    });
  });

  it("cleans pasted authorization codes", () => {
    for (const pasted of [
      "  abc_1-2 \n",
      "abc_\n1-2",
      "?code=abc_1-2",
      "code=abc_1-2&state=x",
      "https://example.com/cb?state=x&code=abc_1-2#top",
    ]) {
      assert.equal(cleanAuthorizationCode(pasted), "abc_1-2");
    }
    assert.equal(cleanAuthorizationCode(" \n"), "");
  });

  it("exchanges a code for a token and revokes it", async () => {
    const annict = createAnnictOAuth();
    const session = await exchangeOAuthCode(" ?code=valid ", {
      client: CLIENT,
      fetchFn: annict.fetchFn,
    });
    assert.equal(session.accessToken, "tok_abc");
    assert.equal(session.scope, "read write");
    assert.equal(session.createdAt, 1700000000);
    assert.deepEqual(annict.requests[0].params, {
      client_id: "cid_1",
      client_secret: "sec_1",
      grant_type: "authorization_code",
      redirect_uri: OOB,
      code: "valid",
    });

    await revokeOAuthToken(session.accessToken, { client: CLIENT, fetchFn: annict.fetchFn });
    const revoke = annict.requests[1];
    assert.equal(revoke.url, "https://api.annict.com/oauth/revoke");
    assert.equal(revoke.headers.Authorization, "Bearer tok_abc");
    assert.deepEqual(revoke.params, {
      client_id: "cid_1",
      client_secret: "sec_1",
      token: "tok_abc",
    });
  });

  it("reports invalid codes, empty input, connection errors, and builds without credentials", async () => {
    const { fetchFn, requests } = createAnnictOAuth();
    await assert.rejects(
      exchangeOAuthCode("expired", { client: CLIENT, fetchFn }),
      /認証コードが無効か、有効期限が切れています/,
    );
    await assert.rejects(exchangeOAuthCode("  ", { client: CLIENT, fetchFn }), /入力してください/);
    await assert.rejects(
      exchangeOAuthCode("valid", {
        client: CLIENT,
        fetchFn: async () => {
          throw new Error("offline");
        },
      }),
      /接続できませんでした/,
    );
    await assert.rejects(
      exchangeOAuthCode("valid", {
        client: CLIENT,
        fetchFn: async () => new Response("bad gateway", { status: 502 }),
      }),
      /HTTP 502/,
    );

    const empty = { clientId: "cid_1", clientSecret: "" };
    assert.equal(isOAuthClientConfigured(empty), false);
    assert.throws(() => buildAuthorizeUrl(empty), /ANNICT_CLIENT_ID/);
    await assert.rejects(
      exchangeOAuthCode("valid", { client: empty, fetchFn }),
      /ANNICT_CLIENT_SECRET/,
    );
    assert.equal(requests.length, 1);
  });

  it("requests only api.annict.com and exposes no auth settings in the manifest", () => {
    const manifest = JSON.parse(
      readFileSync(new URL("../plugins/annict/plugin.json", import.meta.url), "utf8"),
    );
    assert.deepEqual(manifest.capabilities, {
      network: { hosts: ["api.annict.com"] },
    });
    assert.ok(manifest.settings.every((s) => !s.key.startsWith("oauth") && s.type !== "secret"));
  });
});

describe("sync-annict-env script", () => {
  function setup(t, dotenv) {
    const root = mkdtempSync(join(tmpdir(), "annict-env-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, "scripts"));
    mkdirSync(join(root, "plugins/annict/src"), { recursive: true });
    const script = join(root, "scripts/sync-annict-env.mjs");
    copyFileSync(new URL("../scripts/sync-annict-env.mjs", import.meta.url), script);
    if (dotenv !== undefined) writeFileSync(join(root, ".env"), dotenv);
    const output = join(root, "plugins/annict/src/oauth-client.generated.ts");
    const { ANNICT_CLIENT_ID, ANNICT_CLIENT_SECRET, ...baseEnv } = process.env;
    return {
      output,
      run: (env = {}, ...args) =>
        spawnSync(process.execPath, [script, ...args], {
          env: { ...baseEnv, ...env },
          encoding: "utf8",
        }),
      load: async () => {
        const mod = await import(`${pathToFileURL(output).href}?t=${Math.random()}`);
        return [mod.BUILTIN_OAUTH_CLIENT_ID, mod.BUILTIN_OAUTH_CLIENT_SECRET];
      },
    };
  }

  it("writes empty strings when nothing is configured", async (t) => {
    const { run, load } = setup(t);
    assert.equal(run().status, 0);
    assert.deepEqual(await load(), ["", ""]);
  });

  it("reads .env and prefers non-empty environment variables", async (t) => {
    const { run, load } = setup(
      t,
      `# comment\nANNICT_CLIENT_ID=file_id\nexport ANNICT_CLIENT_SECRET="file 'secret" # note\n`,
    );
    assert.equal(run({ ANNICT_CLIENT_ID: "" }, "--require").status, 0);
    assert.deepEqual(await load(), ["file_id", "file 'secret"]);

    assert.equal(run({ ANNICT_CLIENT_ID: 'env"id', ANNICT_CLIENT_SECRET: "env_secret" }).status, 0);
    assert.deepEqual(await load(), ['env"id', "env_secret"]);
  });

  it("fails with --require when a credential is missing, without printing the other one", (t) => {
    const { run, output } = setup(t);
    const both = run({}, "--require");
    assert.equal(both.status, 1);
    assert.match(both.stderr, /ANNICT_CLIENT_ID と ANNICT_CLIENT_SECRET/);

    const partial = run({ ANNICT_CLIENT_ID: "visible_id" }, "--require");
    assert.equal(partial.status, 1);
    assert.match(partial.stderr, /^ANNICT_CLIENT_SECRET が/);
    assert.doesNotMatch(partial.stderr + partial.stdout, /visible_id/);
    assert.equal(existsSync(output), false);
  });

  it("does not rewrite an unchanged file", (t) => {
    const { run, output } = setup(t);
    const env = { ANNICT_CLIENT_ID: "a", ANNICT_CLIENT_SECRET: "b" };
    run(env);
    const past = new Date("2020-01-01T00:00:00Z");
    utimesSync(output, past, past);
    run(env);
    assert.equal(statSync(output).mtimeMs, past.getTime());
    run({ ...env, ANNICT_CLIENT_ID: "c" });
    assert.notEqual(statSync(output).mtimeMs, past.getTime());
  });
});

describe("record draft", () => {
  it("is discarded when the program changes or the record completes, and kept otherwise", () => {
    const snap = (sessionKey, status) => ({ ...createEmptySnapshot(), sessionKey, status });
    assert.equal(shouldResetDraft(snap("a", "tracking"), snap("a", "pending_confirm")), false);
    assert.equal(shouldResetDraft(snap("a", "recording"), snap("a", "error")), false);
    assert.equal(shouldResetDraft(snap("a", "recording"), snap("a", "recorded")), true);
    assert.equal(shouldResetDraft(snap("a", "recorded"), snap("a", "recorded")), false);
    assert.equal(shouldResetDraft(snap("a", "tracking"), snap("b", "tracking")), true);
  });
});

describe("Annict plugin main flow", () => {
  it("logs in with a pasted code, logs out, clears the session on 401, and records an episode only once", async (t) => {
    const annict = createAnnictOAuth();
    const storage = new Map();
    const listeners = {};
    const messages = [];
    const openedUrls = [];
    let graphqlStatus = 200;
    let searches = 0;
    let works = [];
    let records = 0;
    const notices = [];

    globalThis.__mockStorage = {
      getItem: async (key) => storage.get(key) ?? null,
      setItem: async (key, value) => void storage.set(key, value),
      removeItem: async (key) => void storage.delete(key),
    };
    globalThis.__mockMarin = {
      settings: () => ({}),
      state: () => makeBaseState(),
      on: (name, listener) => {
        listeners[name] = listener;
      },
      normalizeTitle: () => null,
      postMessage: (message) => messages.push(structuredClone(message)),
      registerCommand() {},
      notify: (message) => notices.push(message),
      openUrl: (url) => openedUrls.push(url),
      openWindow() {},
      openPanel() {},
      closeWindow() {},
    };
    t.mock.method(globalThis, "fetch", async (url, init) => {
      if (url !== "https://api.annict.com/graphql") return annict.fetchFn(url, init);
      if (graphqlStatus !== 200) return jsonResponse({}, graphqlStatus);
      if (init.body.includes("createRecord")) {
        records++;
        return jsonResponse({ data: { createRecord: { record: { id: "record-1" } } } });
      }
      if (!init.body.includes("searchWorks")) {
        return jsonResponse({ data: { viewer: { username: "alice", name: "Alice" } } });
      }
      searches++;
      return jsonResponse({ data: { s0: { nodes: works } } });
    });

    const send = (message) => listeners.message(message);
    const snapshot = () => messages.at(-1)?.snapshot;
    const until = async (predicate) => {
      const deadline = Date.now() + 5_000;
      while (!predicate()) {
        assert.ok(Date.now() < deadline, `timed out: ${predicate}`);
        await new Promise((r) => setTimeout(r, 5));
      }
    };
    const login = async () => {
      send({ type: "oauth-exchange-code", code: " valid\n" });
      await until(
        () => snapshot().authState === "authenticated" && snapshot().status === "unmatched",
      );
    };

    await import("../plugins/annict/main.ts");
    await until(() => snapshot()?.status === "unauthenticated");
    assert.equal(snapshot().authState, "logged_out");

    send({ type: "oauth-open-authorize" });
    assert.deepEqual(openedUrls, [buildAuthorizeUrl(CLIENT)]);

    send({ type: "oauth-exchange-code", code: "expired" });
    await until(() => /認証コードが無効/.test(snapshot().authMessage ?? ""));
    assert.equal(snapshot().authState, "logged_out");

    await login();
    assert.equal(snapshot().viewer.username, "alice");
    assert.equal(snapshot().authMessage, null);
    assert.ok(searches > 0);
    assert.equal(JSON.parse(storage.get("annict.oauth.v1")).accessToken, "tok_abc");

    send({ type: "oauth-logout" });
    await until(() => annict.requests.at(-1).url.endsWith("/oauth/revoke"));
    assert.equal(snapshot().authState, "logged_out");
    assert.equal(storage.has("annict.oauth.v1"), false);

    for (const status of [401, 403]) {
      graphqlStatus = 200;
      await login();
      graphqlStatus = status;
      send({ type: "verify-auth" });
      await until(() => snapshot().authState === "logged_out");
      assert.match(snapshot().authMessage, /再度ログインしてください/);
      assert.equal(storage.has("annict.oauth.v1"), false);
    }

    graphqlStatus = 200;
    await login();
    works = [
      {
        id: "work-1",
        annictId: 1,
        title: "葬送のフリーレン 第2期",
        viewerStatusState: "WATCHING",
        episodes: {
          nodes: [{ id: "ep-1", annictId: 11, number: 1, sortNumber: 1, viewerDidTrack: false }],
        },
      },
    ];
    send({ type: "retry-resolve" });
    await until(() => snapshot().status === "tracking");
    const submit = {
      type: "submit-record",
      sessionKey: snapshot().sessionKey,
      ratingState: "GREAT",
      comment: null,
      closeConfirmWindow: false,
    };
    send(submit);
    await until(() => notices.some((n) => n.startsWith("Annict に記録しました")));
    await new Promise((r) => setTimeout(r, 0));
    send(submit);
    await until(() => notices.includes("Annict で記録済みのエピソードです。") || records > 1);
    assert.equal(records, 1);

    assert.doesNotMatch(JSON.stringify(messages), /tok_abc|sec_1/);
    assert.doesNotMatch(storage.get("annict.snapshot.v1"), /tok_abc|sec_1/);
  });
});
