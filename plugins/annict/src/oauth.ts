import { AnnictApiError, type FetchLike } from "./annict";
import { BUILTIN_OAUTH_CLIENT_ID, BUILTIN_OAUTH_CLIENT_SECRET } from "./oauth-client.generated";

const AUTHORIZE_ENDPOINT = "https://api.annict.com/oauth/authorize";
const TOKEN_ENDPOINT = "https://api.annict.com/oauth/token";
const REVOKE_ENDPOINT = "https://api.annict.com/oauth/revoke";
const REDIRECT_URI = "urn:ietf:wg:oauth:2.0:oob";
const SCOPE = "read write";
const REQUEST_TIMEOUT_MS = 15_000;

export const OAUTH_UNCONFIGURED_MESSAGE =
  "開発ビルドに OAuth クライアント情報が含まれていません。.env に ANNICT_CLIENT_ID と ANNICT_CLIENT_SECRET を設定してビルドしてください。";

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

export interface StoredOAuthSession {
  accessToken: string;
  tokenType: string;
  scope: string;
  createdAt: number | null;
  obtainedAt: number;
}

const BUILTIN_CLIENT: OAuthClient = {
  clientId: BUILTIN_OAUTH_CLIENT_ID,
  clientSecret: BUILTIN_OAUTH_CLIENT_SECRET,
};

export function isOAuthClientConfigured(client: OAuthClient = BUILTIN_CLIENT): boolean {
  return Boolean(client.clientId && client.clientSecret);
}

function requireClient(client: OAuthClient): OAuthClient {
  if (!isOAuthClientConfigured(client)) throw new AnnictApiError(OAUTH_UNCONFIGURED_MESSAGE);
  return client;
}

export function buildAuthorizeUrl(client: OAuthClient = BUILTIN_CLIENT): string {
  const params = new URLSearchParams({
    client_id: requireClient(client).clientId,
    response_type: "code",
    redirect_uri: REDIRECT_URI,
    scope: SCOPE,
  });
  return `${AUTHORIZE_ENDPOINT}?${params.toString()}`;
}

/** 貼り付けられた文字列から空白を除き、`code=` を含む URL やクエリの場合はその値を取り出す。 */
export function cleanAuthorizationCode(raw: string): string {
  const compact = raw.replace(/\s+/g, "");
  const fromQuery = /(?:^|[?&])code=([^&#]*)/.exec(compact);
  return fromQuery ? fromQuery[1] : compact;
}

function postForm(
  endpoint: string,
  client: OAuthClient,
  params: Record<string, string>,
  fetchFn: FetchLike,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetchFn(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
      ...headers,
    },
    body: new URLSearchParams({
      client_id: client.clientId,
      client_secret: client.clientSecret,
      ...params,
    }).toString(),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

function describeTokenError(code: unknown, httpStatus: number): string {
  switch (code) {
    case "invalid_grant":
      return "認証コードが無効か、有効期限が切れています。認可ページを開き直し、新しいコードを貼り付けてください。";
    case "invalid_client":
      return "このビルドの OAuth クライアント情報が Annict に拒否されました。プラグインを最新版に更新してください。";
    default:
      return `アクセストークンを取得できませんでした (${typeof code === "string" ? code : `HTTP ${httpStatus}`})。`;
  }
}

export async function exchangeOAuthCode(
  rawCode: string,
  options: { client?: OAuthClient; fetchFn?: FetchLike } = {},
): Promise<StoredOAuthSession> {
  const { fetchFn = fetch } = options;
  const client = requireClient(options.client ?? BUILTIN_CLIENT);
  const code = cleanAuthorizationCode(rawCode);
  if (!code) throw new AnnictApiError("認証コードを入力してください。");

  let res: Response;
  try {
    res = await postForm(
      TOKEN_ENDPOINT,
      client,
      { grant_type: "authorization_code", redirect_uri: REDIRECT_URI, code },
      fetchFn,
    );
  } catch (e: unknown) {
    throw new AnnictApiError(
      `Annict に接続できませんでした: ${e instanceof Error ? e.message : String(e)}`,
    );
  }

  let body: Record<string, unknown> = {};
  try {
    body = ((await res.json()) as Record<string, unknown> | null) ?? {};
  } catch {
    // JSON 以外の応答は HTTP ステータスで通知する
  }
  if (!res.ok || typeof body.access_token !== "string" || !body.access_token) {
    throw new AnnictApiError(describeTokenError(body.error, res.status), res.status);
  }

  return {
    accessToken: body.access_token,
    tokenType: typeof body.token_type === "string" ? body.token_type : "bearer",
    scope: typeof body.scope === "string" ? body.scope : SCOPE,
    createdAt: typeof body.created_at === "number" ? body.created_at : null,
    obtainedAt: Date.now(),
  };
}

export async function revokeOAuthToken(
  token: string,
  options: { client?: OAuthClient; fetchFn?: FetchLike } = {},
): Promise<void> {
  const { fetchFn = fetch } = options;
  const client = requireClient(options.client ?? BUILTIN_CLIENT);
  const res = await postForm(REVOKE_ENDPOINT, client, { token }, fetchFn, {
    Authorization: `Bearer ${token}`,
  });
  if (!res.ok) {
    throw new AnnictApiError(`トークンを失効できませんでした (HTTP ${res.status})`, res.status);
  }
}
