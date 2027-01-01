# 開発ガイド

pnpm ワークスペース構成のリポジトリ。`plugins/<name>/` ごとに、プラグインを個別に追加・ビルド・リリースできる。

## ビルド

Node.js 22 以上と pnpm を使用する。

```sh
pnpm install
pnpm run typecheck
pnpm test
pnpm run build
```

ビルド成果物は `dist/<name>/` に出力される。

Annict 視聴記録のログイン機能を使うには、[OAuth クライアント情報](../plugins/annict/README.md#開発)の設定が必要。

## ホットリロード

1. marin の「設定 → プラグイン」で「開発者モード」を ON にする。
2. リポジトリ直下で `pnpm run dev` を実行する。
3. marin のプラグイン一覧で対象のプラグインを ON にする。以降はファイルを保存するたびに自動で再読み込みされる。

## プラグインの追加

1. `plugins/<name>/` に `plugin.json`、エントリファイル（`main.ts`、`Panel.tsx` など）、`README.md` を作成する。
2. 複数のプラグインで共有するコードは、`packages/<shared>/` にワークスペースパッケージとして配置する。
3. `pnpm run typecheck` と `pnpm run build` を実行し、`dist/<name>/` が出力されることを確認する。
4. ルートの `README.md` の表にプラグインを追加する。

## CI と GitHub Actions の固定

Pull Request と main への push で、`.github/workflows/ci.yml` が型チェック・テスト・ビルドと、`actions.lock` の検証を実行する。

`uses:` にはバージョンタグを書き、コミット SHA は `.github/workflows/actions.lock` で固定する。ワークフローの追加や `uses:` の変更後は、次のコマンドでロックファイルを更新する。

```sh
gh extension install github/gh-actions-lock
gh actions-lock
```

## リリース

`<name>@v0.1.0` 形式のタグを push すると、`.github/workflows/release.yml` が対象のプラグインをビルドし、GitHub Releases に公開する。公開したプラグインは、marin から `fastsnowy/marin-plugins/<name>` で導入できる。
