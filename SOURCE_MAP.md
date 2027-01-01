# ファイルの場所

作業の基点はこのファイルと `package.json` があるフォルダです。

## 動作するコード

| 目的 | 編集先 |
| --- | --- |
| Windows の起動、依存関係 | [START.cmd](START.cmd) ・ [package.json](package.json) ・ [package-lock.json](package-lock.json) |
| 画面、表示、頂点の選択 | [editor/index.html](editor/index.html) ・ [style.css](editor/style.css) ・ [editor.mjs](editor/editor.mjs) |
| 日本語・英語の選択と画面翻訳 | [i18n.mjs](editor/i18n.mjs) ・ [英語の表示文](editor/en.mjs) ・ [AI 依頼文](server/ai-link.mjs) |
| ヘルプ、ツールチップ、AI連携ガイド | [help.mjs](editor/help.mjs) ・ [英語の表示文](editor/en.mjs) ・ [画面](editor/index.html) ・ [スタイル](editor/style.css) |
| 参照画像の切り替え・拡大、点と範囲、メモのブラウザ内保存 | [editor/editor.mjs](editor/editor.mjs) の `setupReferences`、[画面](editor/index.html) と [スタイル](editor/style.css) |
| 画像全体・登録箇所・AI 見本の重ね表示、位置合わせ、視点復元 | [viewer.mjs](editor/viewer.mjs) の `createImageOverlay`、[editor.mjs](editor/editor.mjs) の `cropRect` と `overlay.show` |
| 小窓の視点登録、切り替え、メインと入替、移動とサイズ変更 | [viewer.mjs](editor/viewer.mjs) の `createPinnedView` と `createImageOverlay`、[画面](editor/index.html) の `#pinned`、[スタイル](editor/style.css) |
| AI 範囲の塗り分け・履歴、見本の切り抜きと確認、依頼の固定 | [viewer.mjs](editor/viewer.mjs) ・ [editor.mjs](editor/editor.mjs) ・ [workspace.mjs](server/workspace.mjs) |
| 場所別の指示、番号、スクショの添付、個別取得 | [editor.mjs](editor/editor.mjs) の `regionUI` ・ [viewer.mjs](editor/viewer.mjs) の `setPins` と `captureRegion` ・ [workspace.mjs](server/workspace.mjs) ・ [brief.mjs](core/brief.mjs) ・ [ai-link.mjs](server/ai-link.mjs) ・ [cli.mjs](ai/cli.mjs) |
| 3D 表示、ブラシのプレビュー、カーブの制御点・手描き・丸み・補間、視点 | [editor/viewer.mjs](editor/viewer.mjs) |
| 表示モード、変形量の色分け、頂点、透過、軸視点、視点に追従する光源、断面 | [editor/viewer.mjs](editor/viewer.mjs) の `displaySettings` と `createViewLighting`、[editor/index.html](editor/index.html) の `#lookPanel`、[editor/style.css](editor/style.css) |
| 接続関係、範囲、変形の共通計算 | [core/brush.mjs](core/brush.mjs) |
| 座標・法線の部分更新、面の高速選択と外接箱の更新 | [editor/geometry.mjs](editor/geometry.mjs) ・ [editor/viewer.mjs](editor/viewer.mjs) |
| 編集差分の送受信、直前の版からの同期 | [server/workspace.mjs](server/workspace.mjs) ・ [server/app.mjs](server/app.mjs) ・ [editor/editor.mjs](editor/editor.mjs) |
| 版・履歴、固定した依頼、提案と検証 | [server/workspace.mjs](server/workspace.mjs) |
| OBJ・STL・GLB の解析、座標変換、書き出し | [server/model-io.mjs](server/model-io.mjs) |
| モデルの選択、ドロップ、ダウンロード、作業ごとの API | [editor/editor.mjs](editor/editor.mjs) の `setupModels` ・ [server/app.mjs](server/app.mjs) |
| 端末連携の開始・終了、QR、認証、選択したモデルへの中継 | [server/devices.mjs](server/devices.mjs) ・ [editor/devices.mjs](editor/devices.mjs) ・ [server/app.mjs](server/app.mjs) |
| 指での編集と 2 本指での視点操作、端末間の更新 | [editor/viewer.mjs](editor/viewer.mjs) ・ [editor/editor.mjs](editor/editor.mjs) |
| プロジェクトの一覧・原本を含む永続化と復元 | [server/projects.mjs](server/projects.mjs) ・ [editor/editor.mjs](editor/editor.mjs) ・ [server/app.mjs](server/app.mjs) |
| 小窓の輪郭差、視点ごとの配置、AI 添付、反映率 | [viewer.mjs](editor/viewer.mjs) の `drawContours` と `viewCamera`、[editor.mjs](editor/editor.mjs) の `requestView` と `render`、[workspace.mjs](server/workspace.mjs) |
| 試用する変位の平滑化 | [core/smooth.py](core/smooth.py) |
| ローカル起動、起動確認とポート | [START.cmd](START.cmd) ・ [起動確認.cmd](起動確認.cmd) ・ [server/start.mjs](server/start.mjs) ・ [server/app.mjs](server/app.mjs) |
| 配信するファイル、API のルーティング | [server/app.mjs](server/app.mjs) |
| モデル別の AI 接続 URL、依頼の状態、比較案の提出 | [server/app.mjs](server/app.mjs) ・ [server/ai-link.mjs](server/ai-link.mjs) ・ [editor/editor.mjs](editor/editor.mjs) の `copyAiUrl` |
| 初回の依頼文と、取得・検証・差分提出を行う Node.js 用の補助ファイル | [server/ai-link.mjs](server/ai-link.mjs) の `aiPrompt` ・ [editor/editor.mjs](editor/editor.mjs) の `copyAiPrompt` ・ [ai/edit.cjs](ai/edit.cjs) |
| Python の起動、原型の識別 | [server/sample.mjs](server/sample.mjs) |
| Web 起動時の曲面生成 | [core/sample.mjs](core/sample.mjs) |
| Python 版の曲面生成 | [core/sample.py](core/sample.py) |
| 外部AIからの操作窓口、見本の JPEG 書き出し先 `output/requests/` | [ai/cli.mjs](ai/cli.mjs) |
| 依頼の要約、手作業の基準と編集可能範囲、PC 内での差分計算と提案 | [core/brief.mjs](core/brief.mjs) ・ [server/workspace.mjs](server/workspace.mjs) ・ [ai/local.mjs](ai/local.mjs) |
| AI・ローカル処理の共通仕様、Codex スキル、連携テスト | [docs/AI.md](docs/AI.md) ・ [SKILL.md](.agents/skills/mesh-studio/SKILL.md) ・ [tests/ai.test.mjs](tests/ai.test.mjs) |
| 公開用 ZIP と同梱物の確認 | [tools/release.py](tools/release.py) ・ [公開手順](docs/RELEASE.md) ・ [第三者のライセンス](THIRD_PARTY_NOTICES.md) |
| API と画面の検証 | [tests/server.test.mjs](tests/server.test.mjs) ・ [tests/browser.test.mjs](tests/browser.test.mjs) |
| モデル変換、破損データ、作業の分離、再起動後の復元 | [tests/models.test.mjs](tests/models.test.mjs) |
| 端末連携のアクセス制限、QR 読み取り、タッチと PC の共同編集 | [tests/devices.test.mjs](tests/devices.test.mjs) ・ [tests/touch.test.mjs](tests/touch.test.mjs) |
| 初期表示の時間と転送量 | [tests/startup.mjs](tests/startup.mjs) |
| 50 万頂点の GLB を生成してブラウザで編集・書き出し | [tests/large-mesh.mjs](tests/large-mesh.mjs) |

## どこに何を残すか

| 置き場所 | 役割 |
| --- | --- |
| `editor/` ・ `server/` ・ `core/` ・ `ai/` | 採用した実装。表示、状態管理、数値計算、外部操作の順に役割を分ける |
| `tests/` | 繰り返し使うテスト。必要になった固定入力だけを `tests/fixtures/` に置く |
| `projects/studio-<UUID>/` | 1 回の保存ごとに一覧用の `info.json` と作業形状・画像・視点の `project.json` を作る |
| `output/<作業名>/` | 画像、比較用 HTML、診断ログ、再生成できる書き出し。実装や作品がここに依存しないようにする |
| `.local/` ・ `.venv/` ・ `node_modules/` | ローカルのキャッシュ、ツール、依存関係 |
| [docs/DESIGN.md](docs/DESIGN.md) | プロジェクトの目的、共同編集の流れ、データとAPIの設計 |
| [HANDOFF.md](HANDOFF.md) | 現在地と次に検証する一連の操作。引き継ぎを日付別に増やさず、この1ファイルを更新する |

`projects/` と `output/` は両方とも Git の対象外ですが、制作データは削除可能な出力と区別してバックアップします。採用した実装をテストや生成ファイルの中に置いたままにしません。
