# Discord ステータス (discord-presence)

marin でライブ視聴している番組を、自分の Discord アカウントのステータス (Rich Presence) に表示するプラグインです。

- 表示内容: 番組名 (エンリッチャーの作品名と話数があればそれ、なければ番組表のタイトル)、チャンネル名、番組の経過時間
- メンバー一覧には「<番組名> を視聴中」と表示されます。
- 録画やファイルの再生中と、停止中は表示しません。

PC で起動している Discord アプリにローカル IPC (`discord-ipc-*`) で接続します。ログインやトークンは不要です。Discord を後から起動しても、15 秒以内に接続します。

## 設定

| 設定 | 内容 |
| --- | --- |
| Discord アプリケーション ID | 通常は変更不要です。自分で作った Discord アプリケーションの名前で表示したいときは、[Developer Portal](https://discord.com/developers/applications) で作ったアプリの Application ID を入力します。 |
