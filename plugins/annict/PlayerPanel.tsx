import { cleanup, computed, host, mount, Scroll, signal, Text, View } from "nsh";
import { Progress, Slider, Switch } from "nsh/base";
import { Marin, type SettingValues } from "@marin/host";
import { LoginCard } from "./LoginCard";
import { TextField } from "./TextField";
import {
  formatEpisodeLabel,
  RATING_OPTIONS,
  seasonLabel,
  statusStateLabel,
  type AnnictRatingState,
} from "./src/annict";
import {
  createEmptySnapshot,
  isSnapshotMessage,
  loadStoredSnapshot,
  shouldResetDraft,
  type PluginActionMessage,
  type SessionLifecycleStatus,
  type SharedSessionSnapshot,
} from "./src/bridge";
import {
  DEFAULT_SETTINGS,
  readSettings,
  shouldSkipEpisode,
  type AnnictPluginSettings,
  type RecordMode,
} from "./src/settings";
import { formatDurationClock } from "./src/tracker";

Marin.attach(host.params.marin as string);

const settings = signal<AnnictPluginSettings>(readSettings(Marin.settings()));
const snapshot = signal<SharedSessionSnapshot>(createEmptySnapshot(settings().threshold_percent));

const authState = computed(() => snapshot().authState);
const authMessage = computed(() => snapshot().authMessage);
const isAuthed = computed(() => authState() === "authenticated");

const pickerOpen = signal<boolean>(false);
const searchInput = signal<string>("");
const pinWorkOnSelect = signal<boolean>(true);
const rating = signal<AnnictRatingState | null>(null);
const comment = signal<string>("");

function postAction(msg: PluginActionMessage): void {
  Marin.postMessage(msg);
}

function searchWorks(): void {
  postAction({ type: "manual-search", query: searchInput() });
}

function togglePicker(): void {
  const next = !pickerOpen();
  pickerOpen.set(next);
  const seriesTitle = snapshot().context?.seriesTitle;
  if (next && !searchInput() && seriesTitle) searchInput.set(seriesTitle);
}

function updateSettings(patch: Partial<AnnictPluginSettings>): void {
  const next = { ...settings(), ...patch };
  settings.set(next);
  const rawPatch: SettingValues = {};
  for (const [k, v] of Object.entries(patch)) {
    if (v !== undefined) {
      rawPatch[k] = v as string | number | boolean;
    }
  }
  Marin.setSettings(rawPatch);
}

function applySnapshot(next: SharedSessionSnapshot): void {
  if (shouldResetDraft(snapshot(), next)) {
    rating.set(null);
    comment.set("");
  }
  snapshot.set(next);
}

const stopSettings = Marin.on("settings", (raw) => {
  settings.set(readSettings(raw));
});

const stopMessage = Marin.on("message", (msg) => {
  if (isSnapshotMessage(msg)) {
    applySnapshot(msg.snapshot);
  }
});

void (async () => {
  const stored = await loadStoredSnapshot();
  if (stored && stored.revision >= snapshot().revision) {
    applySnapshot(stored);
  }
  postAction({ type: "request-snapshot" });
})();

function lifecycleBadgeLabel(status: SessionLifecycleStatus): string {
  switch (status) {
    case "idle":
      return "待機中";
    case "ineligible":
      return "対象外";
    case "unauthenticated":
      return "未ログイン";
    case "resolving":
      return "照合中";
    case "unmatched":
      return "未一致";
    case "tracking":
      return "計測中";
    case "already_recorded":
      return "記録済み";
    case "pending_confirm":
      return "確認待ち";
    case "recording":
      return "送信中";
    case "recorded":
      return "記録完了";
    case "skipped":
      return "スキップ済み";
    case "error":
      return "エラー";
  }
}

const RECORD_MODES: Array<{ value: RecordMode; label: string }> = [
  { value: "confirm", label: "ポップアップ" },
  { value: "panel", label: "右パネル" },
  { value: "auto", label: "自動記録" },
  { value: "manual", label: "手動のみ" },
];

function RecordCard() {
  const viewerLabel = computed(() => {
    const { viewer } = snapshot();
    return viewer ? `@${viewer.username}` : "ログイン中";
  });

  return (
    <View class="rounded-lg border border-border p-3 gap-2.5">
      <View class="flex-row items-center justify-between">
        <Text class="text-sm font-semibold text-foreground">照合作品・記録操作</Text>
        <View class="flex-row items-center gap-1.5">
          <Text class="text-xs text-muted-foreground">
            {viewerLabel()}
          </Text>
          <View
            role="button"
            onPress={() => postAction({ type: "verify-auth" })}
            class="rounded bg-muted px-2 py-0.5"
          >
            <Text class="text-xs text-foreground">確認</Text>
          </View>
          <View
            role="button"
            onPress={() => postAction({ type: "oauth-logout" })}
            class="rounded bg-muted px-2 py-0.5"
          >
            <Text class="text-xs text-muted-foreground">ログアウト</Text>
          </View>
        </View>
      </View>

      {() => {
        const snap = snapshot();
        const work = snap.selectedWork;
        const ep = snap.selectedEpisode;

        return work ? (
          <View class="rounded-md bg-muted p-2.5 gap-1">
            <View class="flex-row items-center justify-between">
              <Text class="text-xs font-semibold text-foreground flex-1 pr-2">
                {work.title}
              </Text>
              <View
                role="button"
                onPress={() =>
                  Marin.openUrl(
                    ep
                      ? `https://annict.com/works/${work.annictId}/episodes/${ep.annictId}`
                      : `https://annict.com/works/${work.annictId}`,
                  )
                }
                class="rounded bg-background px-2 py-0.5"
              >
                <Text class="text-xs text-foreground">開く</Text>
              </View>
            </View>

            <View class="flex-row items-center justify-between">
              <Text class="text-xs text-muted-foreground">
                {[
                  seasonLabel(work.seasonYear, work.seasonName),
                  `状態: ${statusStateLabel(work.viewerStatusState)}`,
                ]
                  .filter(Boolean)
                  .join(" / ")}
              </Text>
              {snap.pinnedWorkAnnictId === work.annictId ? (
                <View
                  role="button"
                  onPress={() => postAction({ type: "clear-work-pin" })}
                  class="rounded bg-background px-1.5 py-0.5"
                >
                  <Text class="text-xs text-muted-foreground">固定を解除</Text>
                </View>
              ) : null}
            </View>

            <Text class="text-xs text-foreground mt-0.5">
              {ep
                ? `${formatEpisodeLabel(ep)}${ep.viewerDidTrack ? "（記録済み）" : ""}`
                : "エピソード未選択（下の「作品検索・話数変更」から選べます）"}
            </Text>
          </View>
        ) : (
          <View class="rounded-md bg-muted p-2.5 gap-1">
            <Text class="text-xs text-muted-foreground">
              {snap.sessionKey
                ? "一致する作品がありません。手動検索で作品を選択できます。"
                : "アニメ番組の再生を開始すると自動で作品を照合します。"}
            </Text>
          </View>
        );
      }}

      <View class="gap-1.5">
        <View class="flex-row gap-1.5">
          {RATING_OPTIONS.map((opt) => (
            <View
              role="button"
              onPress={() => rating.set(rating() === opt.value ? null : opt.value)}
              class={
                rating() === opt.value
                  ? "flex-1 rounded bg-primary py-1 items-center"
                  : "flex-1 rounded bg-muted py-1 items-center"
              }
            >
              <Text
                class={
                  rating() === opt.value
                    ? "text-xs text-primary-foreground"
                    : "text-xs text-foreground"
                }
              >
                {opt.label}
              </Text>
            </View>
          ))}
        </View>
        <TextField value={comment} placeholder="コメント（任意）" />
      </View>

      {() => {
        const snap = snapshot();
        const skipped = shouldSkipEpisode(snap.selectedEpisode, settings());
        const canRecord = Boolean(
          snap.selectedWork &&
            snap.selectedEpisode &&
            !skipped &&
            snap.status !== "recording" &&
            snap.status !== "resolving",
        );

        return (
          <View class="flex-row gap-1.5">
            <View
              role="button"
              disabled={!canRecord}
              onPress={() => {
                if (!canRecord) return;
                postAction({
                  type: "submit-record",
                  sessionKey: snap.sessionKey,
                  ratingState: rating(),
                  comment: comment().trim() || null,
                  closeConfirmWindow: false,
                });
              }}
              class={
                canRecord
                  ? "flex-1 rounded-lg bg-primary py-2 items-center"
                  : "flex-1 rounded-lg bg-muted py-2 items-center"
              }
            >
              <Text
                class={
                  canRecord
                    ? "text-xs font-medium text-primary-foreground"
                    : "text-xs text-muted-foreground"
                }
              >
                {snap.status === "recording" ? "送信中..." : skipped ? "記録済み" : "今すぐ記録する"}
              </Text>
            </View>
            <View
              role="button"
              onPress={() => Marin.openWindow("confirm")}
              class="rounded-lg bg-muted px-3 py-2 items-center"
            >
              <Text class="text-xs text-foreground">確認ウインドウ</Text>
            </View>
          </View>
        );
      }}

      <View class="border-t border-border pt-2 gap-2">
        <View class="flex-row items-center justify-between">
          <View role="button" onPress={togglePicker}>
            <Text class="text-xs font-medium text-foreground">
              {pickerOpen() ? "作品検索・話数変更を閉じる" : "作品検索・話数変更を開く"}
            </Text>
          </View>
          <View
            role="button"
            onPress={() => postAction({ type: "retry-resolve" })}
            class="rounded bg-muted px-2 py-0.5"
          >
            <Text class="text-xs text-foreground">再照合</Text>
          </View>
        </View>

        {pickerOpen() ? (
          <View class="gap-2">
            <TextField
              value={searchInput}
              placeholder="作品名を入力"
              action={{
                label: () => "検索",
                disabled: () => searchInput().trim().length === 0,
                onPress: searchWorks,
              }}
            />

            <View class="flex-row items-center justify-between">
              <Text class="text-xs text-muted-foreground">シリーズへ作品を固定</Text>
              <Switch
                checked={pinWorkOnSelect()}
                trackClass="w-8 h-4.5 rounded-full bg-muted checked:bg-primary p-0.5 justify-center"
                thumbClass="size-3.5 rounded-full bg-background checked:translate-x-3.5"
                onChange={(e) => pinWorkOnSelect.set(e.checked)}
              />
            </View>

            {() => {
              const { candidates, selectedWork: work, selectedEpisode: ep } = snapshot();
              return (
                <View class="gap-2">
                  {candidates.length > 0 ? (
                    <View class="gap-1">
                      <Text class="text-xs text-muted-foreground">作品候補</Text>
                      {candidates.slice(0, 6).map((cand) => {
                        const isSelected = work?.annictId === cand.annictId;
                        return (
                          <View
                            role="button"
                            onPress={() =>
                              postAction({
                                type: "select-work",
                                workAnnictId: cand.annictId,
                                pinForSeries: pinWorkOnSelect(),
                              })
                            }
                            class={
                              isSelected
                                ? "rounded border border-primary bg-muted p-2 gap-0.5"
                                : "rounded border border-border p-2 gap-0.5"
                            }
                          >
                            <Text class="text-xs font-medium text-foreground">{cand.title}</Text>
                            <Text class="text-xs text-muted-foreground">
                              {[
                                seasonLabel(cand.seasonYear, cand.seasonName),
                                statusStateLabel(cand.viewerStatusState),
                                `全${cand.episodesCount}話`,
                              ]
                                .filter(Boolean)
                                .join(" / ")}
                            </Text>
                          </View>
                        );
                      })}
                    </View>
                  ) : null}

                  {work && work.episodes.length > 0 ? (
                    <View class="gap-1">
                      <Text class="text-xs text-muted-foreground">エピソード選択</Text>
                      {work.episodes.slice(0, 25).map((item) => {
                        const isEp = ep?.annictId === item.annictId;
                        return (
                          <View
                            role="button"
                            onPress={() =>
                              postAction({
                                type: "select-episode",
                                episodeAnnictId: item.annictId,
                              })
                            }
                            class={
                              isEp
                                ? "rounded border border-primary bg-muted px-2 py-1.5 flex-row items-center justify-between"
                                : "rounded border border-border px-2 py-1.5 flex-row items-center justify-between"
                            }
                          >
                            <Text class="text-xs text-foreground flex-1 pr-2">
                              {formatEpisodeLabel(item)}
                            </Text>
                            {item.viewerDidTrack ? (
                              <Text class="text-xs text-muted-foreground">済</Text>
                            ) : null}
                          </View>
                        );
                      })}
                    </View>
                  ) : null}
                </View>
              );
            }}
          </View>
        ) : null}
      </View>
    </View>
  );
}

function PlayerPanel() {
  cleanup(() => {
    stopSettings();
    stopMessage();
  });

  return (
    <Scroll class="flex-1 bg-background" contentClass="gap-4 p-4">
      {() => {
        const snap = snapshot();
        const s = settings();
        const pct = Math.round(snap.progressPercent);

        return (
          <View class="rounded-lg border border-border p-3 gap-2">
            <View class="flex-row items-center justify-between">
              <View class="flex-row items-center gap-2">
                <Text class="text-sm font-semibold text-foreground">Annict 視聴記録</Text>
                <View class="rounded bg-muted px-2 py-0.5">
                  <Text class="text-xs text-foreground">{lifecycleBadgeLabel(snap.status)}</Text>
                </View>
              </View>
              <Switch
                checked={s.enabled}
                trackClass="w-9 h-5 rounded-full bg-muted checked:bg-primary p-0.5 justify-center"
                thumbClass="size-4 rounded-full bg-background checked:translate-x-4"
                onChange={(e) => updateSettings({ enabled: e.checked })}
              />
            </View>

            <Text class="text-xs text-foreground">
              {snap.context
                ? [
                    snap.context.seriesTitle,
                    snap.context.episodeText ??
                      (snap.context.episodeNumber !== null
                        ? `第${snap.context.episodeNumber}話`
                        : ""),
                    snap.context.subtitle ? `「${snap.context.subtitle}」` : "",
                  ]
                    .filter(Boolean)
                    .join(" ")
                : "再生中の番組はありません"}
            </Text>

            <Progress
              value={Math.min(100, Math.max(0, snap.progressPercent))}
              class="w-full"
              trackClass="h-2 w-full rounded-full bg-muted overflow-hidden"
              indicatorClass="h-2 rounded-full bg-primary"
            />

            <View class="flex-row items-center justify-between">
              <Text class="text-xs text-muted-foreground">
                {`累積視聴: ${formatDurationClock(snap.watchedMs)} / ${formatDurationClock(snap.durationMs)}`}
              </Text>
              <Text class="text-xs font-mono text-muted-foreground">
                {`${pct}% (目標 ${s.threshold_percent}%)`}
              </Text>
            </View>

            {snap.statusMessage ? (
              <Text class="text-xs text-muted-foreground">{snap.statusMessage}</Text>
            ) : null}

            {snap.status === "pending_confirm" &&
            snap.selectedWork &&
            snap.selectedEpisode &&
            !shouldSkipEpisode(snap.selectedEpisode, s) ? (
              <View class="rounded-md border border-primary bg-muted p-2.5 gap-2 mt-1">
                <Text class="text-xs font-medium text-foreground">
                  {`しきい値 (${s.threshold_percent}%) に到達しました。記録しますか？`}
                </Text>
                <View class="flex-row gap-2">
                  <View
                    role="button"
                    onPress={() =>
                      postAction({
                        type: "submit-record",
                        sessionKey: snap.sessionKey,
                        ratingState: rating(),
                        comment: comment().trim() || null,
                        closeConfirmWindow: true,
                      })
                    }
                    class="flex-1 rounded bg-primary py-1.5 items-center"
                  >
                    <Text class="text-xs font-medium text-primary-foreground">記録する</Text>
                  </View>
                  <View
                    role="button"
                    onPress={() =>
                      postAction({
                        type: "skip-session",
                        sessionKey: snap.sessionKey,
                        closeConfirmWindow: true,
                      })
                    }
                    class="rounded bg-background px-3 py-1.5 items-center"
                  >
                    <Text class="text-xs text-foreground">スキップ</Text>
                  </View>
                </View>
              </View>
            ) : null}
          </View>
        );
      }}

      {isAuthed() ? (
        <RecordCard />
      ) : (
        <LoginCard
          authState={authState}
          authMessage={authMessage}
          postAction={postAction}
          onOpenWindow={() => Marin.openWindow("confirm")}
        />
      )}

      {() => {
        const s = settings();
        return (
          <View class="rounded-lg border border-border p-3 gap-3">
            <View class="flex-row items-center justify-between">
              <Text class="text-sm font-semibold text-foreground">動作設定</Text>
              <View
                role="button"
                onPress={() => Marin.run({ type: "openSettings", page: "plugins" })}
                class="rounded bg-muted px-2 py-0.5"
              >
                <Text class="text-xs text-foreground">詳細設定</Text>
              </View>
            </View>

            <View class="gap-1">
              <View class="flex-row items-center justify-between">
                <Text class="text-xs text-foreground">記録しきい値（放送時間に対する割合）</Text>
                <View
                  role="button"
                  onPress={() =>
                    updateSettings({ threshold_percent: DEFAULT_SETTINGS.threshold_percent })
                  }
                >
                  <Text class="text-xs font-mono text-muted-foreground">
                    {`${s.threshold_percent}%`}
                  </Text>
                </View>
              </View>
              <Slider
                min={10}
                max={100}
                step={5}
                value={s.threshold_percent}
                class="h-5 w-full justify-center"
                indicatorClass="h-1.5 rounded-full bg-muted"
                rangeClass="rounded-full bg-primary"
                thumbClass="size-4 rounded-full bg-foreground"
                onChange={(e) => updateSettings({ threshold_percent: e.value as number })}
              />
            </View>

            <View class="gap-1">
              <Text class="text-xs text-muted-foreground">しきい値到達時の動作</Text>
              <View class="flex-row flex-wrap gap-1.5">
                {RECORD_MODES.map((m) => {
                  const active = s.record_mode === m.value;
                  return (
                    <View
                      role="button"
                      onPress={() => updateSettings({ record_mode: m.value })}
                      class={
                        active
                          ? "rounded bg-primary px-2.5 py-1.5 items-center"
                          : "rounded bg-muted px-2.5 py-1.5 items-center"
                      }
                    >
                      <Text
                        class={
                          active ? "text-xs text-primary-foreground" : "text-xs text-foreground"
                        }
                      >
                        {m.label}
                      </Text>
                    </View>
                  );
                })}
              </View>
            </View>

            <View class="flex-row items-center justify-between">
              <Text class="text-xs text-foreground">記録済みエピソードはスキップ</Text>
              <Switch
                checked={s.skip_recorded}
                trackClass="w-9 h-5 rounded-full bg-muted checked:bg-primary p-0.5 justify-center"
                thumbClass="size-4 rounded-full bg-background checked:translate-x-4"
                onChange={(e) => updateSettings({ skip_recorded: e.checked })}
              />
            </View>

            <View class="flex-row items-center justify-between">
              <Text class="text-xs text-foreground">アニメ番組のみ対象にする</Text>
              <Switch
                checked={s.anime_only}
                trackClass="w-9 h-5 rounded-full bg-muted checked:bg-primary p-0.5 justify-center"
                thumbClass="size-4 rounded-full bg-background checked:translate-x-4"
                onChange={(e) => updateSettings({ anime_only: e.checked })}
              />
            </View>
          </View>
        );
      }}
    </Scroll>
  );
}

mount(() => <PlayerPanel />);
