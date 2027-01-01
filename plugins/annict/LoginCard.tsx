import { computed, signal, Text, View } from "nsh";
import { TextField } from "./TextField";
import type { OAuthAuthState, PluginActionMessage } from "./src/bridge";
import { OAUTH_UNCONFIGURED_MESSAGE } from "./src/oauth";

export function LoginCard(props: {
  authState: () => OAuthAuthState;
  authMessage: () => string | null;
  postAction: (msg: PluginActionMessage) => void;
  onOpenWindow?: () => void;
}) {
  const { authState, authMessage, postAction, onOpenWindow } = props;
  const authCode = signal<string>("");
  const configured = computed(() => authState() !== "unconfigured");
  const exchanging = computed(() => authState() === "exchanging");

  const openAuthorizePage = () => {
    if (exchanging()) return;
    authCode.set("");
    postAction({ type: "oauth-open-authorize" });
  };
  const login = () => postAction({ type: "oauth-exchange-code", code: authCode() });

  return (
    <View class="rounded-lg border border-border p-3 gap-2.5">
      <Text class="text-sm font-semibold text-foreground">Annict ログイン</Text>
      {configured() ? (
        <View class="gap-2.5">
          <Text class="text-xs text-muted-foreground">
            ブラウザでアクセスを承認し、表示された認証コードをコピーしてください。
          </Text>
          <View
            role="button"
            disabled={exchanging()}
            onPress={openAuthorizePage}
            class="rounded-md bg-muted py-2 items-center"
          >
            <Text class="text-xs font-medium text-foreground">
              1. Annict の認可ページをブラウザで開く
            </Text>
          </View>
          <View class="gap-1.5">
            <Text class="text-xs font-medium text-foreground">2. 認証コードを入力してログイン</Text>
            <TextField
              value={authCode}
              placeholder="認証コードを入力"
              action={{
                label: () => (exchanging() ? "ログイン中..." : "ログイン"),
                disabled: () => exchanging() || authCode().trim().length === 0,
                onPress: login,
              }}
            />
            {authMessage() ? (
              <Text class="text-xs text-foreground">{authMessage()}</Text>
            ) : null}
            {onOpenWindow ? (
              <View
                role="button"
                onPress={onOpenWindow}
                class="rounded-md bg-muted py-1.5 items-center"
              >
                <Text class="text-xs text-foreground">別ウインドウで入力する</Text>
              </View>
            ) : null}
          </View>
        </View>
      ) : (
        <Text class="text-xs text-muted-foreground">{OAUTH_UNCONFIGURED_MESSAGE}</Text>
      )}
    </View>
  );
}
