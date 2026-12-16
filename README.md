# marin-plugins

[marin](https://github.com/fastsnowy/marin) のプラグイン集です。[marin-plugin-sdk](https://www.npmjs.com/package/marin-plugin-sdk) で作っています。

| プラグイン | 内容 |
| --- | --- |
| [nico-jikkyo](nico-jikkyo/) | ニコニコ実況のコメントを映像の上に流す |
| [discord-presence](discord-presence/) | 視聴中の番組を Discord のステータスに表示する |

## 開発

```sh
pnpm install
pnpm typecheck && pnpm lint && pnpm test
pnpm dev     # marin の開発者モードで読み込むフォルダへ、変更のたびにビルドする
pnpm build   # dist/<プラグイン名>/ に出力する
```

marin の **設定 → プラグイン** で開発者モードをオンにし、プラグインを有効にしてください。
