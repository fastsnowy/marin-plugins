# 開発ガイド

pnpm ワークスペース構成のリポジトリです。`plugins/<name>/` ごとに、プラグインを個別に追加・ビルド・リリースできます。

## ビルド

Node.js 22 以上と pnpm を使用します。

```sh
pnpm install
pnpm run typecheck
pnpm test
pnpm run build
```

ビルド成果物は `dist/<name>/` に出力されます。

Annict 視聴記録のログイン機能を使うには、[OAuth クライアント情報](../plugins/annict/README.md#開発)の設定が必要です。

## ホットリロード

1. marin の「設定 → プラグイン」で「開発者モード」を ON にします。
2. リポジトリ直下で `pnpm run dev` を実行します。
3. marin のプラグイン一覧で対象のプラグインを ON にします。以降はファイルを保存するたびに自動で再読み込みされます。

## プラグインの追加

1. `plugins/<name>/` に `plugin.json`、エントリファイル（`main.ts`、`Panel.tsx` など）、`README.md` を作成します。
2. 複数のプラグインで共有するコードは、`packages/<shared>/` にワークスペースパッケージとして配置します。
3. `pnpm run typecheck` と `pnpm run build` を実行し、`dist/<name>/` が出力されることを確認します。
4. ルートの `README.md` の表にプラグインを追加します。

## リリース

`<name>@v0.1.0` 形式のタグを push すると、`.github/workflows/release.yml` が対象のプラグインをビルドし、GitHub Releases に公開します。公開したプラグインは、marin から `fastsnowy/marin-plugins/<name>` でも導入できます。
