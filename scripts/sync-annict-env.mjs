import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const KEYS = ["ANNICT_CLIENT_ID", "ANNICT_CLIENT_SECRET"];
const envPath = fileURLToPath(new URL("../.env", import.meta.url));
const outputPath = fileURLToPath(
  new URL("../plugins/annict/src/oauth-client.generated.ts", import.meta.url),
);

const fileEnv = existsSync(envPath) ? parseEnv(readFileSync(envPath, "utf8")) : {};
const [clientId, clientSecret] = KEYS.map(
  (key) => process.env[key]?.trim() || fileEnv[key]?.trim() || "",
);

if (process.argv.includes("--require")) {
  const missing = KEYS.filter((_, i) => ![clientId, clientSecret][i]);
  if (missing.length > 0) {
    console.error(
      `${missing.join(" と ")} が設定されていません。GitHub Actions Secrets または .env に設定してください。`,
    );
    process.exit(1);
  }
}

const source = `// scripts/sync-annict-env.mjs が生成するファイル。編集・コミットしない。
export const BUILTIN_OAUTH_CLIENT_ID: string = ${JSON.stringify(clientId)};
export const BUILTIN_OAUTH_CLIENT_SECRET: string = ${JSON.stringify(clientSecret)};
`;

// 内容が同じ場合に書き込むと、marin-plugin dev が不要な再ビルドを行う
if (!existsSync(outputPath) || readFileSync(outputPath, "utf8") !== source) {
  writeFileSync(outputPath, source);
}
