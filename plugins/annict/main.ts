import { Marin, type State } from "@marin/host";
import {
  AnnictApiError,
  fetchViewer,
  formatEpisodeLabel,
  matchEpisodeInWork,
  recordEpisodeOnAnnict,
  resolveProgramOnAnnict,
  searchAnnictWorks,
  type AnnictEpisode,
  type AnnictRatingState,
  type AnnictViewer,
  type AnnictWork,
} from "./src/annict";
import {
  clearOAuthSession,
  createEmptySnapshot,
  isPluginMessage,
  loadOAuthSession,
  loadSavedProgress,
  loadSeriesPins,
  saveOAuthSession,
  saveProgressMap,
  saveSeriesPins,
  saveStoredSnapshot,
  type OAuthAuthState,
  type SessionLifecycleStatus,
  type SharedSessionSnapshot,
} from "./src/bridge";
import {
  buildAuthorizeUrl,
  exchangeOAuthCode,
  isOAuthClientConfigured,
  revokeOAuthToken,
  type StoredOAuthSession,
} from "./src/oauth";
import {
  evaluateEligibility,
  readSettings,
  shouldSkipEpisode,
  type AnnictPluginSettings,
} from "./src/settings";
import { extractMediaContext, type ExtractedMediaContext } from "./src/title";
import { WatchTracker } from "./src/tracker";

const PROGRESS_PERSIST_INTERVAL_MS = 10_000;

let settings: AnnictPluginSettings = readSettings(Marin.settings());
let currentState: State = Marin.state();
const tracker = new WatchTracker();

let oauthSession: StoredOAuthSession | null = null;
let oauthExchanging = false;
let authMessage: string | null = null;

let seriesPins: Record<string, number> = {};
let viewer: AnnictViewer | null = null;
let verifiedTokenValue = "";

let activeContext: ExtractedMediaContext | null = null;
let activeContextSignature = "";
let candidates: AnnictWork[] = [];
let selectedWork: AnnictWork | null = null;
let selectedEpisode: AnnictEpisode | null = null;
let manualSelectionInSession = false;

let sessionStatus: SessionLifecycleStatus = "idle";
let statusMessage: string | null = null;
let ineligibleReason: string | null = null;
let thresholdActionHandled = false;
let recordingInFlight = false;

let revision = 0;
let resolveSeq = 0;
let viewerSeq = 0;
let lastPersistedAt = 0;

function activeAccessToken(): string {
  return oauthSession?.accessToken ?? "";
}

function computeAuthState(): OAuthAuthState {
  if (oauthExchanging) return "exchanging";
  if (oauthSession?.accessToken) return "authenticated";
  if (!isOAuthClientConfigured()) return "unconfigured";
  return "logged_out";
}

function buildContext(state: State): ExtractedMediaContext | null {
  if (state.mode === "idle" || state.failed) return null;
  const rawTitle = state.program?.name || state.title || state.source || "";
  const normalized = rawTitle ? Marin.normalizeTitle(rawTitle) : null;
  const ctx = extractMediaContext({
    mode: state.mode,
    stateTitle: state.title,
    source: state.source,
    program: state.program,
    enrichment: state.enrichment,
    normalized,
  });
  return ctx.seriesTitle ? ctx : null;
}

function contextSig(ctx: ExtractedMediaContext | null): string {
  if (!ctx) return "";
  return `${ctx.seriesKey}|${ctx.episodeNumber ?? ""}|${ctx.subtitle ?? ""}`;
}

function currentPinnedWorkId(): number | null {
  if (!activeContext?.seriesKey) return null;
  return seriesPins[activeContext.seriesKey] ?? null;
}

function buildSnapshot(progress?: {
  sessionKey: string | null;
  watchedMs: number;
  durationMs: number | null;
  progressPercent: number;
  thresholdReached: boolean;
  isPlaying: boolean;
}): SharedSessionSnapshot {
  const evalRes = tracker.evaluateThreshold(settings.threshold_percent);
  const key = progress ? progress.sessionKey : tracker.getCurrentKey();
  return {
    revision: ++revision,
    updatedAt: Date.now(),
    authState: computeAuthState(),
    authMessage,
    status: sessionStatus,
    statusMessage,
    ineligibleReason,
    sessionKey: key,
    watchedMs: progress ? progress.watchedMs : 0,
    durationMs: progress ? progress.durationMs : null,
    progressPercent: progress ? progress.progressPercent : evalRes.progressPercent,
    thresholdPercent: settings.threshold_percent,
    thresholdReached: progress ? progress.thresholdReached : evalRes.thresholdReached,
    isPlaying: progress ? progress.isPlaying : false,
    context: activeContext,
    pinnedWorkAnnictId: currentPinnedWorkId(),
    candidates,
    selectedWork,
    selectedEpisode,
    viewer,
  };
}

let latestSnapshot: SharedSessionSnapshot = createEmptySnapshot(settings.threshold_percent);

async function emitSnapshot(
  persistNow: boolean,
  progressOverride?: {
    sessionKey: string | null;
    watchedMs: number;
    durationMs: number | null;
    progressPercent: number;
    thresholdReached: boolean;
    isPlaying: boolean;
  },
): Promise<void> {
  const baseProgress = progressOverride ?? {
    sessionKey: latestSnapshot.sessionKey,
    watchedMs: latestSnapshot.watchedMs,
    durationMs: latestSnapshot.durationMs,
    progressPercent: latestSnapshot.progressPercent,
    thresholdReached: latestSnapshot.thresholdReached,
    isPlaying: latestSnapshot.isPlaying,
  };
  latestSnapshot = buildSnapshot(baseProgress);
  Marin.postMessage({ type: "snapshot", snapshot: latestSnapshot });

  const now = Date.now();
  if (persistNow || now - lastPersistedAt >= PROGRESS_PERSIST_INTERVAL_MS) {
    lastPersistedAt = now;
    await Promise.all([
      saveStoredSnapshot(latestSnapshot),
      saveProgressMap(tracker.exportSavedProgress()),
    ]);
  }
}

async function invalidateExpiredOAuthSession(reason?: string): Promise<void> {
  oauthSession = null;
  viewer = null;
  verifiedTokenValue = "";
  authMessage = reason || "OAuth セッションが無効になりました。再度ログインしてください。";
  await clearOAuthSession();
  recomputeTrackingStatus();
  await emitSnapshot(true);
}

async function refreshViewer(silent = true): Promise<void> {
  const token = activeAccessToken();
  if (!token) {
    viewer = null;
    verifiedTokenValue = "";
    await emitSnapshot(true);
    return;
  }
  if (viewer && verifiedTokenValue === token && silent) {
    return;
  }
  const seq = ++viewerSeq;
  try {
    const v = await fetchViewer(token);
    if (seq !== viewerSeq) return;
    viewer = v;
    verifiedTokenValue = token;
    authMessage = null;
    if (!silent) {
      Marin.notify(`Annict 接続確認: @${v.username}`);
    }
    await emitSnapshot(true);
  } catch (e: unknown) {
    if (seq !== viewerSeq) return;
    if (e instanceof AnnictApiError && e.isAuthError) {
      await invalidateExpiredOAuthSession(
        "OAuth トークンが無効または失効しています。再度ログインしてください。",
      );
      if (!silent) {
        Marin.notify("Annict の OAuth セッションが失効しています。再度ログインしてください。", "warn");
      }
      return;
    }
    if (!silent) {
      Marin.notify(
        `Annict 接続確認エラー: ${e instanceof Error ? e.message : String(e)}`,
        "error",
      );
    }
    await emitSnapshot(true);
  }
}

async function revokeQuietly(session: StoredOAuthSession): Promise<void> {
  try {
    await revokeOAuthToken(session.accessToken);
  } catch {
    // 失効できない場合もローカルの処理は続ける
  }
}

async function handleOAuthOpenAuthorize(): Promise<void> {
  if (!isOAuthClientConfigured()) return;
  authMessage = null;
  Marin.openUrl(buildAuthorizeUrl());
  await emitSnapshot(true);
}

async function handleOAuthExchangeCode(rawCode: string): Promise<void> {
  if (oauthExchanging) return;
  oauthExchanging = true;
  authMessage = null;
  let received: StoredOAuthSession | null = null;
  let verified: AnnictViewer;

  try {
    await emitSnapshot(true);
    received = await exchangeOAuthCode(rawCode);
    verified = await fetchViewer(received.accessToken);
  } catch (e: unknown) {
    oauthExchanging = false;
    authMessage = e instanceof Error ? e.message : String(e);
    Marin.notify(`Annict ログイン失敗: ${authMessage}`, "error");
    await emitSnapshot(true);
    if (received) await revokeQuietly(received);
    return;
  }

  viewerSeq++;
  oauthSession = received;
  viewer = verified;
  verifiedTokenValue = received.accessToken;
  try {
    await saveOAuthSession(received);
  } catch {
    Marin.notify(
      "Annict のログイン情報を保存できませんでした。marin の再起動後に再度ログインが必要です。",
      "warn",
    );
  }
  oauthExchanging = false;
  Marin.notify(`Annict にログインしました (@${verified.username})`);

  if (latestSnapshot.sessionKey) {
    await resolveCurrentSession();
  } else {
    recomputeTrackingStatus();
    await emitSnapshot(true);
  }
}

async function handleOAuthLogout(): Promise<void> {
  const previous = oauthSession;
  viewerSeq++;
  resolveSeq++;
  oauthSession = null;
  viewer = null;
  verifiedTokenValue = "";
  authMessage = null;
  candidates = [];
  selectedWork = null;
  selectedEpisode = null;
  await clearOAuthSession();

  recomputeTrackingStatus();
  await emitSnapshot(true);
  Marin.notify("Annict からログアウトしました。");

  if (previous) await revokeQuietly(previous);
}

function recomputeTrackingStatus(): void {
  if (!latestSnapshot.sessionKey) {
    sessionStatus = ineligibleReason && currentState.mode !== "idle" ? "ineligible" : "idle";
    return;
  }
  if (!activeAccessToken()) {
    sessionStatus = "unauthenticated";
    statusMessage = "Annict にログインしてください。";
    return;
  }
  if (
    sessionStatus === "recorded" ||
    sessionStatus === "skipped" ||
    sessionStatus === "recording" ||
    sessionStatus === "pending_confirm"
  ) {
    return;
  }
  if (!selectedWork || !selectedEpisode) {
    sessionStatus = "unmatched";
    statusMessage = selectedWork
      ? "作品は一致しましたが該当する話数を特定できませんでした。"
      : "一致する Annict の作品が見つかりませんでした。";
    return;
  }
  if (shouldSkipEpisode(selectedEpisode, settings)) {
    sessionStatus = "already_recorded";
    statusMessage = "Annict で記録済みのエピソードです。";
    return;
  }
  sessionStatus = "tracking";
  statusMessage = null;
}

async function resolveCurrentSession(): Promise<void> {
  const sessionKey = latestSnapshot.sessionKey;
  const ctx = activeContext;
  if (!sessionKey || !ctx) return;

  const token = activeAccessToken();
  if (!token) {
    recomputeTrackingStatus();
    await emitSnapshot(true);
    return;
  }

  const seq = ++resolveSeq;
  sessionStatus = "resolving";
  statusMessage = "Annict の作品・エピソードを照合中...";
  await emitSnapshot(true);

  void refreshViewer(true);

  try {
    const pinnedId = currentPinnedWorkId();
    const res = await resolveProgramOnAnnict(token, ctx, pinnedId);
    if (seq !== resolveSeq || latestSnapshot.sessionKey !== sessionKey) return;

    candidates = res.candidates;
    selectedWork = res.matchedWork;
    selectedEpisode = res.matchedEpisode;

    recomputeTrackingStatus();
    await emitSnapshot(true);
    await maybeTriggerThresholdAction();
  } catch (e: unknown) {
    if (seq !== resolveSeq || latestSnapshot.sessionKey !== sessionKey) return;
    if (e instanceof AnnictApiError && e.isAuthError) {
      await invalidateExpiredOAuthSession();
      return;
    }
    sessionStatus = "error";
    statusMessage = e instanceof Error ? e.message : String(e);
    await emitSnapshot(true);
  }
}

async function maybeTriggerThresholdAction(): Promise<void> {
  if (!latestSnapshot.sessionKey || !latestSnapshot.thresholdReached) return;
  if (thresholdActionHandled || recordingInFlight) return;
  if (sessionStatus === "resolving") return;
  if (sessionStatus === "recorded" || sessionStatus === "skipped") return;

  if (settings.record_mode === "manual") {
    return;
  }

  if (!activeAccessToken()) {
    thresholdActionHandled = true;
    Marin.notify("Annict: 未ログインのため記録を保留しました（Annict パネルからログインできます）。", "warn");
    return;
  }

  if (shouldSkipEpisode(selectedEpisode, settings)) {
    thresholdActionHandled = true;
    sessionStatus = "already_recorded";
    statusMessage = "Annict で記録済みのためスキップしました。";
    await emitSnapshot(true);
    return;
  }

  if (!selectedWork || !selectedEpisode) {
    thresholdActionHandled = true;
    if (settings.record_mode === "confirm" && candidates.length > 0) {
      sessionStatus = "pending_confirm";
      statusMessage = "記録するエピソードを選択して確認してください。";
      await emitSnapshot(true);
      Marin.openWindow("confirm");
    } else if (settings.record_mode === "panel") {
      sessionStatus = "pending_confirm";
      statusMessage = "記録する作品・エピソードを選択してください。";
      await emitSnapshot(true);
      Marin.openPanel("player");
    } else {
      Marin.notify(
        "Annict: 作品または話数を自動特定できなかったため記録を保留しました。",
        "warn",
      );
    }
    return;
  }

  thresholdActionHandled = true;

  if (settings.record_mode === "auto") {
    await executeRecord({
      ratingState: null,
      comment: null,
      closeConfirmWindow: false,
    });
    return;
  }

  sessionStatus = "pending_confirm";
  statusMessage = `視聴時間が ${settings.threshold_percent}% に到達しました。記録するか確認してください。`;
  await emitSnapshot(true);

  if (settings.record_mode === "confirm") {
    Marin.openWindow("confirm");
  } else if (settings.record_mode === "panel") {
    Marin.openPanel("player");
    Marin.notify(`Annict: 視聴記録の確認（${selectedWork.title} ${formatEpisodeLabel(selectedEpisode)}）`);
  }
}

async function executeRecord(params: {
  ratingState: AnnictRatingState | null;
  comment: string | null;
  closeConfirmWindow: boolean;
}): Promise<void> {
  if (recordingInFlight) return;
  const token = activeAccessToken();
  if (!token) {
    Marin.notify("Annict にログインしてください。", "warn");
    return;
  }
  if (!selectedWork || !selectedEpisode) {
    Marin.notify("記録対象の作品とエピソードを選択してください。", "warn");
    return;
  }
  if (shouldSkipEpisode(selectedEpisode, settings)) {
    Marin.notify("Annict で記録済みのエピソードです。", "warn");
    return;
  }

  const targetWork = selectedWork;
  const targetEpisode = selectedEpisode;
  const targetSessionKey = latestSnapshot.sessionKey;

  recordingInFlight = true;
  const prevStatus = sessionStatus;
  sessionStatus = "recording";
  statusMessage = "Annict に視聴記録を送信しています...";
  await emitSnapshot(true);

  try {
    const result = await recordEpisodeOnAnnict({
      token,
      work: targetWork,
      episode: targetEpisode,
      comment: params.comment,
      ratingState: params.ratingState,
      updateWorkStatusMode: settings.update_work_status,
    });

    const updatedEp: AnnictEpisode = { ...targetEpisode, viewerDidTrack: true };
    const updatedWork: AnnictWork = {
      ...targetWork,
      viewerStatusState: result.workStatusUpdated ? "WATCHING" : targetWork.viewerStatusState,
      episodes: targetWork.episodes.map((ep) =>
        ep.annictId === updatedEp.annictId ? updatedEp : ep,
      ),
    };
    candidates = candidates.map((w) => (w.annictId === updatedWork.annictId ? updatedWork : w));
    if (latestSnapshot.sessionKey === targetSessionKey) {
      selectedWork = updatedWork;
      selectedEpisode = updatedEp;
      sessionStatus = "recorded";
      thresholdActionHandled = true;
      tracker.markThresholdHandled();
      statusMessage = result.workStatusUpdated
        ? "Annict に視聴記録を作成し、作品ステータスを「見てる」に更新しました。"
        : "Annict に視聴記録を作成しました。";
    }

    const epLabel = formatEpisodeLabel(updatedEp);
    await emitSnapshot(true);

    Marin.notify(`Annict に記録しました: ${updatedWork.title} ${epLabel}`);
    if (params.closeConfirmWindow) {
      Marin.closeWindow("confirm");
    }
  } catch (e: unknown) {
    if (e instanceof AnnictApiError && e.isAuthError) {
      await invalidateExpiredOAuthSession();
      Marin.notify("Annict の OAuth セッションが失効しています。再度ログインしてください。", "error");
      return;
    }
    sessionStatus = prevStatus === "pending_confirm" ? "pending_confirm" : "error";
    const errMsg = e instanceof Error ? e.message : String(e);
    statusMessage = errMsg;
    await emitSnapshot(true);
    Marin.notify(`Annict 記録エラー: ${errMsg}`, "error");
  } finally {
    recordingInFlight = false;
  }
}

async function handleStateUpdate(nextState: State): Promise<void> {
  currentState = nextState;
  const eligibility = evaluateEligibility(nextState, settings);
  ineligibleReason = eligibility.reason;

  const progress = tracker.update(
    nextState,
    settings.threshold_percent,
    Date.now(),
    eligibility.eligible,
  );

  if (!eligibility.eligible || !progress.sessionKey) {
    if (progress.sessionChanged) {
      resolveSeq++;
      activeContext = buildContext(nextState);
      activeContextSignature = contextSig(activeContext);
      candidates = [];
      selectedWork = null;
      selectedEpisode = null;
      manualSelectionInSession = false;
      thresholdActionHandled = false;
    } else {
      activeContext = buildContext(nextState);
    }
    sessionStatus = nextState.mode === "idle" ? "idle" : "ineligible";
    statusMessage = eligibility.reason;
    await emitSnapshot(progress.sessionChanged, progress);
    return;
  }

  const nextCtx = buildContext(nextState);
  const nextSig = contextSig(nextCtx);

  if (progress.sessionChanged) {
    activeContext = nextCtx;
    activeContextSignature = nextSig;
    candidates = [];
    selectedWork = null;
    selectedEpisode = null;
    manualSelectionInSession = false;
    thresholdActionHandled = progress.thresholdReached && !progress.justReachedThreshold;
    statusMessage = null;
    await emitSnapshot(true, progress);
    await resolveCurrentSession();
    return;
  }

  if (
    nextCtx &&
    nextSig !== activeContextSignature &&
    !manualSelectionInSession &&
    sessionStatus !== "recorded" &&
    sessionStatus !== "recording"
  ) {
    activeContext = nextCtx;
    activeContextSignature = nextSig;
    await emitSnapshot(true, progress);
    await resolveCurrentSession();
    return;
  }

  await emitSnapshot(progress.justReachedThreshold, progress);
  if (progress.justReachedThreshold || (progress.thresholdReached && !thresholdActionHandled)) {
    await maybeTriggerThresholdAction();
  }
}

async function handleManualSearch(query: string): Promise<void> {
  const q = query.trim();
  if (!q) return;
  const token = activeAccessToken();
  if (!token) {
    Marin.notify("Annict にログインしてください。", "warn");
    return;
  }
  const prevStatus = sessionStatus;
  sessionStatus = "resolving";
  statusMessage = `「${q}」を検索中...`;
  await emitSnapshot(true);

  try {
    const found = await searchAnnictWorks(token, [q]);
    const existingIds = new Set(found.map((w) => w.annictId));
    candidates = [...found, ...candidates.filter((w) => !existingIds.has(w.annictId))];
    if (found.length > 0) {
      manualSelectionInSession = true;
      selectedWork = found[0];
      selectedEpisode = activeContext
        ? matchEpisodeInWork(found[0], activeContext).episode ?? found[0].episodes[0] ?? null
        : found[0].episodes[0] ?? null;
    }
    sessionStatus = prevStatus === "pending_confirm" ? "pending_confirm" : "tracking";
    recomputeTrackingStatus();
    if (prevStatus === "pending_confirm" && selectedWork && selectedEpisode) {
      sessionStatus = "pending_confirm";
    }
    await emitSnapshot(true);
  } catch (e: unknown) {
    if (e instanceof AnnictApiError && e.isAuthError) {
      await invalidateExpiredOAuthSession();
      return;
    }
    sessionStatus = "error";
    statusMessage = e instanceof Error ? e.message : String(e);
    await emitSnapshot(true);
  }
}

async function handleSelectWork(workAnnictId: number, pinForSeries: boolean): Promise<void> {
  let target = candidates.find((w) => w.annictId === workAnnictId) ?? null;
  const token = activeAccessToken();
  if (!target && token) {
    try {
      const fetched = await searchAnnictWorks(token, [], workAnnictId);
      if (fetched[0]) {
        target = fetched[0];
        candidates = [target, ...candidates.filter((w) => w.annictId !== workAnnictId)];
      }
    } catch {
      // 取得失敗時は既存候補のみ扱う
    }
  }
  if (!target) return;

  manualSelectionInSession = true;
  selectedWork = target;
  selectedEpisode = activeContext
    ? matchEpisodeInWork(target, activeContext).episode ?? target.episodes[0] ?? null
    : target.episodes[0] ?? null;

  if (pinForSeries && activeContext?.seriesKey) {
    seriesPins = { ...seriesPins, [activeContext.seriesKey]: target.annictId };
    await saveSeriesPins(seriesPins);
  }

  const wasConfirm = sessionStatus === "pending_confirm";
  recomputeTrackingStatus();
  if (wasConfirm && selectedWork) {
    sessionStatus = "pending_confirm";
  }
  await emitSnapshot(true);
}

Marin.registerCommand(
  {
    id: "annict.record-now",
    label: "現在のエピソードを Annict に記録",
  },
  () => {
    void executeRecord({
      ratingState: null,
      comment: null,
      closeConfirmWindow: true,
    });
  },
);

Marin.registerCommand(
  {
    id: "annict.open-confirm",
    label: "Annict 視聴記録の確認ウインドウを開く",
  },
  () => {
    void emitSnapshot(true).then(() => {
      Marin.openWindow("confirm");
    });
  },
);

Marin.registerCommand(
  {
    id: "annict.open-panel",
    label: "Annict パネルを開く",
  },
  () => {
    Marin.openPanel("player");
  },
);

Marin.on("settings", (raw) => {
  settings = readSettings(raw);
  void (async () => {
    await handleStateUpdate(Marin.state());
    recomputeTrackingStatus();
    await emitSnapshot(true);
    await maybeTriggerThresholdAction();
  })();
});

Marin.on("state", (next) => {
  void handleStateUpdate(next);
});

Marin.on("tuned", () => {
  void handleStateUpdate(Marin.state());
});

Marin.on("opened", () => {
  void handleStateUpdate(Marin.state());
});

Marin.on("stopped", () => {
  void handleStateUpdate(Marin.state());
});

Marin.on("message", (raw) => {
  if (!isPluginMessage(raw) || raw.type === "snapshot") return;

  switch (raw.type) {
    case "request-snapshot":
      Marin.postMessage({ type: "snapshot", snapshot: latestSnapshot });
      break;
    case "oauth-open-authorize":
      void handleOAuthOpenAuthorize();
      break;
    case "oauth-exchange-code":
      void handleOAuthExchangeCode(raw.code);
      break;
    case "oauth-logout":
      void handleOAuthLogout();
      break;
    case "verify-auth":
      void refreshViewer(false);
      break;
    case "retry-resolve":
      manualSelectionInSession = false;
      void resolveCurrentSession();
      break;
    case "manual-search":
      void handleManualSearch(raw.query);
      break;
    case "select-work":
      void handleSelectWork(raw.workAnnictId, raw.pinForSeries);
      break;
    case "clear-work-pin":
      if (activeContext?.seriesKey && seriesPins[activeContext.seriesKey] != null) {
        const nextPins = { ...seriesPins };
        delete nextPins[activeContext.seriesKey];
        seriesPins = nextPins;
        manualSelectionInSession = false;
        void saveSeriesPins(seriesPins).then(() => resolveCurrentSession());
      }
      break;
    case "select-episode": {
      if (selectedWork) {
        const ep = selectedWork.episodes.find((e) => e.annictId === raw.episodeAnnictId) ?? null;
        if (ep) {
          manualSelectionInSession = true;
          selectedEpisode = ep;
          const wasConfirm = sessionStatus === "pending_confirm";
          recomputeTrackingStatus();
          if (wasConfirm) sessionStatus = "pending_confirm";
          void emitSnapshot(true);
        }
      }
      break;
    }
    case "submit-record":
      void executeRecord({
        ratingState: raw.ratingState,
        comment: raw.comment,
        closeConfirmWindow: raw.closeConfirmWindow,
      });
      break;
    case "skip-session":
      sessionStatus = "skipped";
      thresholdActionHandled = true;
      tracker.markThresholdHandled();
      statusMessage = "この視聴セッションの記録をスキップしました。";
      void emitSnapshot(true);
      if (raw.closeConfirmWindow) {
        Marin.closeWindow("confirm");
      }
      break;
    case "reset-progress":
      tracker.resetCurrentSession();
      thresholdActionHandled = false;
      recomputeTrackingStatus();
      void handleStateUpdate(Marin.state());
      break;
  }
});

async function bootstrap(): Promise<void> {
  const [savedOAuth, pins, savedProgress] = await Promise.all([
    loadOAuthSession(),
    loadSeriesPins(),
    loadSavedProgress(),
  ]);
  oauthSession = savedOAuth;
  seriesPins = pins;
  tracker.restoreSavedProgress(savedProgress);

  if (oauthSession?.accessToken) {
    void refreshViewer(true);
  }
  await handleStateUpdate(Marin.state());
}

void bootstrap();
