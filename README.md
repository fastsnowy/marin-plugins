# marin-plugins

marin (API v2 / `marin-plugin-sdk`) 向けのプラグインリポジトリです。pnpm ワークスペース構成になっており、`plugins/<name>/` ごとに個別のプラグインを追加・ビルド・リリースできます。

## 収録プラグイン

### `plugins/delogo` (`dev.fastsnowy.delogo` / ロゴ抽出・除去)

再生中の映像フレームから半透明のロゴを解析して AviUtl 互換 `.lgd` (ver 0.1) 形式で保存し、キャプチャ画面のプレビューおよび保存画像へロゴ除去フィルタ (`delogo`) を適用するプラグインです。

主な機能:

- **透過ロゴ抽出**: `Marin.sampleFrames` でデコード映像の指定領域を複数フレーム取得し、2 パス IRLS 回帰により背景平面と透過ロゴ（不透明度 `dp`・YC48 色成分）を分離して自動トリミング後に `.lgd` として保存します。暗い場面と明るい場面をまたいだ追加サンプリング、抽出ロゴの透過プレビュー、サンプルフレーム上での除去前後プレビューに対応しています。
- **キャプチャ画面への適用**: キャプチャウインドウのドロワーパネル（「ロゴ除去」）から有効化、放送局名・サービス ID による自動選択、手動ロゴ切り替え、除去強度（0〜100%）、X/Y 位置補正（px 単位）、外部 `.lgd` / `.lgd2` ファイルの適用を行えます。既定の適用範囲は `capture`（キャプチャのみ）で、再生映像を変更せずにキャプチャだけを処理します。

## 開発とビルド

Node.js 22 以上と `pnpm` を使用します。

```sh
pnpm install
pnpm run typecheck
pnpm run build
```

ビルド成果物は `dist/<プラグイン名>/`（例: `dist/delogo/`）に出力されます。

### marin でのホットリロード開発

1. marin の **設定 → プラグイン** で **開発者モード** を ON にします。
2. このディレクトリで `pnpm run dev` を実行します。
3. marin のプラグイン一覧で対象プラグインを ON にすると、ファイル保存時に自動で再読み込みされます。

## 新しいプラグインの追加方法

1. `plugins/<new-plugin>/plugin.json` とエントリファイル（`main.ts`、`Panel.tsx` など）を作成します。
2. 複数プラグイン間で共有するコードがある場合は `packages/<shared>/` にワークスペースパッケージを配置します。
3. `pnpm run typecheck` と `pnpm run build` を実行すると、`dist/<new-plugin>/` もあわせてビルドされます。
4. GitHub Releases で公開する場合は `<new-plugin>@v0.1.0` 形式のタグを push すると `.github/workflows/release.yml` が対象プラグインをビルドしてリリースを作成します（marin からは `fastsnowy/marin-plugins/<new-plugin>` で導入できます）。
