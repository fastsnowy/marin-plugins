import { cleanup, computed, host, mount, Scroll, signal, Text, View } from "nsh";
import { Progress, Switch } from "nsh/base";
import { Marin } from "@marin/host";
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
  type SharedSessionSnapshot,
} from "./src/bridge";
import { readSettings, shouldSkipEpisode } from "./src/settings";
import { formatDurationClock } from "./src/tracker";

Marin.attach(host.params.marin as string);

const settings = signal(readSettings(Marin.settings()));
const snapshot = signal<SharedSessionSnapshot>(createEmptySnapshot(settings().threshold_percent));
const authState = computed(() => snapshot().authState);
const authMessage = computed(() => snapshot().authMessage);
const isAuthed = computed(() => authState() === "authenticated");

const rating = signal<AnnictRatingState | null>(null);
const comment = signal<string>("");
const pickerOpen = signal<boolean>(false);
const pinWorkOnSelect = signal<boolean>(true);
const searchInput = signal<string>("");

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

function openAnnictPage(snap: SharedSessionSnapshot): void {
  const work = snap.selectedWork;
  const ep = snap.selectedEpisode;
  if (work && ep) {
    Marin.openUrl(`https://annict.com/works/${work.annictId}/episodes/${ep.annictId}`);
  } else if (work) {
    Marin.openUrl(`https://annict.com/works/${work.annictId}`);
  } else {
    Marin.openUrl("https://annict.com");
  }
}

function ConfirmWindow() {
  cleanup(() => {
    stopSettings();
    stopMessage();
  });

  return (
    <View class="flex-1 bg-background">
      <Scroll class="flex-1" contentClass="gap-3 p-4">
        {() => {
          const snap = snapshot();
          const work = snap.selectedWork;
          const ep = snap.selectedEpisode;
          const pct = Math.round(snap.progressPercent);

          return (
            <View class="rounded-lg border border-border p-3 gap-1.5">
              <View class="flex-row items-center justify-between">
                <Text class="text-xs font-medium text-muted-foreground">
                  {`視聴時間 ${formatDurationClock(snap.watchedMs)} / ${formatDurationClock(snap.durationMs)} (${pct}%・しきい値 ${snap.thresholdPercent}%)`}
                </Text>
                {work ? (
                  <View
                    role="button"
                    onPress={() => openAnnictPage(snap)}
                    class="rounded bg-muted px-2 py-0.5"
                  >
                    <Text class="text-xs text-foreground">Annictで開く</Text>
                  </View>
                ) : null}
              </View>

              <Progress
                value={Math.min(100, Math.max(0, snap.progressPercent))}
                class="w-full"
                trackClass="h-1.5 w-full rounded-full bg-muted overflow-hidden"
                indicatorClass="h-1.5 rounded-full bg-primary"
              />

              {work ? (
                <View class="gap-0.5 mt-1">
                  <Text class="text-sm font-semibold text-foreground">{work.title}</Text>
                  <Text class="text-xs text-muted-foreground">
                    {[
                      seasonLabel(work.seasonYear, work.seasonName),
                      `ステータス: ${statusStateLabel(work.viewerStatusState)}`,
                      snap.pinnedWorkAnnictId === work.annictId ? "シリーズ固定中" : "",
                    ]
                      .filter(Boolean)
                      .join(" / ")}
                  </Text>
                </View>
              ) : (
                <View class="gap-0.5 mt-1">
                  <Text class="text-sm font-semibold text-foreground">
                    {snap.context?.seriesTitle ?? "作品未特定"}
                  </Text>
                  <Text class="text-xs text-muted-foreground">
                    {snap.authState === "authenticated"
                      ? "一致する作品が見つかりません。「作品・話数を変更」から検索して選択してください。"
                      : "Annict にログインすると作品を照合できます。"}
                  </Text>
                </View>
              )}

              {ep ? (
                <View class="rounded-md bg-muted px-2.5 py-2 mt-1 flex-row items-center justify-between">
                  <Text class="text-xs font-medium text-foreground flex-1 pr-2">
                    {formatEpisodeLabel(ep)}
                  </Text>
                  {ep.viewerDidTrack ? (
                    <View class="rounded bg-background px-1.5 py-0.5">
                      <Text class="text-xs text-muted-foreground">記録済み</Text>
                    </View>
                  ) : null}
                </View>
              ) : work ? (
                <View class="rounded-md bg-muted px-2.5 py-2 mt-1">
                  <Text class="text-xs text-muted-foreground">
                    エピソードが未選択です。「作品・話数を変更」から話数を選択してください。
                  </Text>
                </View>
              ) : null}

              {snap.statusMessage && snap.status === "error" ? (
                <Text class="text-xs text-foreground mt-1">{`エラー: ${snap.statusMessage}`}</Text>
              ) : null}
            </View>
          );
        }}

        {isAuthed() ? null : (
          <LoginCard authState={authState} authMessage={authMessage} postAction={postAction} />
        )}

        <View class="rounded-lg border border-border p-3 gap-2.5">
          <View class="gap-1">
            <Text class="text-xs text-muted-foreground">評価（任意）</Text>
            <View class="flex-row gap-1.5">
              {RATING_OPTIONS.map((opt) => (
                <View
                  role="button"
                  onPress={() => rating.set(rating() === opt.value ? null : opt.value)}
                  class={
                    rating() === opt.value
                      ? "flex-1 rounded bg-primary py-1.5 items-center"
                      : "flex-1 rounded bg-muted py-1.5 items-center"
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
          </View>

          <View class="gap-1">
            <Text class="text-xs text-muted-foreground">コメント（任意）</Text>
            <TextField value={comment} placeholder="感想メモ（空欄のまま記録できます）" />
          </View>
        </View>

        {isAuthed() ? (
          <View class="rounded-lg border border-border p-3 gap-2">
            <View
              role="button"
              onPress={togglePicker}
              class="flex-row items-center justify-between"
            >
              <Text class="text-xs font-medium text-foreground">作品・話数を変更</Text>
              <Text class="text-xs text-muted-foreground">{pickerOpen() ? "閉じる" : "開く"}</Text>
            </View>

            {pickerOpen() ? (
              <View class="gap-2.5 mt-1">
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
                  <Text class="text-xs text-muted-foreground">
                    作品選択時にこのシリーズへ固定する
                  </Text>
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
                    <View class="gap-2.5">
                      {candidates.length > 0 ? (
                        <View class="gap-1">
                          <Text class="text-xs text-muted-foreground">作品候補</Text>
                          {candidates.slice(0, 6).map((cand) => {
                            const isCurrent = work?.annictId === cand.annictId;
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
                                  isCurrent
                                    ? "rounded border border-primary bg-muted px-2.5 py-1.5 gap-0.5"
                                    : "rounded border border-border px-2.5 py-1.5 gap-0.5"
                                }
                              >
                                <Text class="text-xs font-medium text-foreground">
                                  {cand.title}
                                </Text>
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
                          <Text class="text-xs text-muted-foreground">エピソード一覧</Text>
                          <View class="gap-1">
                            {work.episodes.slice(0, 30).map((item) => {
                              const isEpSelected = ep?.annictId === item.annictId;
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
                                    isEpSelected
                                      ? "rounded border border-primary bg-muted px-2.5 py-1.5 flex-row items-center justify-between"
                                      : "rounded border border-border px-2.5 py-1.5 flex-row items-center justify-between"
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
                        </View>
                      ) : null}
                    </View>
                  );
                }}
              </View>
            ) : null}
          </View>
        ) : null}
      </Scroll>

      {() => {
        const snap = snapshot();
        const busy = snap.status === "recording" || snap.status === "resolving";
        const skipped = shouldSkipEpisode(snap.selectedEpisode, settings());
        const canSubmit = Boolean(
          snap.authState === "authenticated" &&
            snap.selectedWork &&
            snap.selectedEpisode &&
            !skipped &&
            !busy,
        );

        return (
          <View class="border-t border-border bg-background px-4 py-3 flex-row gap-2">
            <View
              role="button"
              disabled={busy}
              onPress={() =>
                postAction({
                  type: "skip-session",
                  sessionKey: snap.sessionKey,
                  closeConfirmWindow: true,
                })
              }
              class="rounded-lg bg-muted px-4 py-2.5 items-center justify-center"
            >
              <Text class="text-xs font-medium text-foreground">今回はスキップ</Text>
            </View>

            <View
              role="button"
              disabled={!canSubmit}
              onPress={() => {
                if (!canSubmit) return;
                postAction({
                  type: "submit-record",
                  sessionKey: snap.sessionKey,
                  ratingState: rating(),
                  comment: comment().trim() || null,
                  closeConfirmWindow: true,
                });
              }}
              class={
                canSubmit
                  ? "flex-1 rounded-lg bg-primary px-4 py-2.5 items-center justify-center"
                  : "flex-1 rounded-lg bg-muted px-4 py-2.5 items-center justify-center"
              }
            >
              <Text
                class={
                  canSubmit
                    ? "text-xs font-semibold text-primary-foreground"
                    : "text-xs font-medium text-muted-foreground"
                }
              >
                {snap.status === "recording" ? "送信中..." : skipped ? "記録済み" : "Annict に記録する"}
              </Text>
            </View>
          </View>
        );
      }}
    </View>
  );
}

mount(() => <ConfirmWindow />);
