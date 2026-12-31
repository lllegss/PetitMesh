# PetitMesh

Edit a static 3D mesh locally. Brush or draw a curve, compare a proposed shape against your own edit and decide whether to accept it. The editor currently has a Japanese interface.

## Run locally

Use Node.js 22 or later, npm and a WebGL 2 browser. Extract the source into a writable folder. On Windows, double-click **START.cmd**. The first run installs dependencies. For a terminal launch from the project root, run

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm start
```

Open the loopback URL printed in the terminal. Keep the server running while you edit. Windows is the primary tested platform. The terminal entry point is available on macOS and Linux.

## Try the editor

1. Drag the built-in surface with **つかむ** (Grab). Drag the background to orbit. Scroll to zoom.
2. At the top right of the viewport, **通常** toggles faces and **ワイヤー** toggles edges. Enable both for an overlay. Turning off the last visible layer activates the other one. Open **詳細設定** for silhouette, displacement, lighting, views and cross sections.
3. Drop an OBJ, STL or static uncompressed triangle GLB into the window. Check units and orientation. Rigs, animation and morph targets are unsupported. Keep the source file.
4. Use **保存・復元** (Save/Restore) to create a local project under `projects/`. Export the committed mesh via **モデル → 書き出し**. Unsaved edits, undo history, requests and pending proposals expire when the server stops.

## Shape and smooth

The main light follows the camera, including when looking underneath the mesh. Adjust the light relative to the screen under **詳細設定 → 視点・光**. **光を正面に戻す** restores the front light without moving the camera. Each pinned view uses its own camera direction.

Select **膨らます** (Inflate, 2) or **へこます** (Deflate, 3). Start a stroke with Ctrl to reverse it or Shift to smooth. The action stays fixed until release. On touch screens, tap the desired brush directly.

**ならす** (Smooth, 4) selects the brush. Its adjacent settings button changes the smoothing method and strength without switching tools. Options are averaging, preserving broad curvature, flattening and relaxing vertex spacing. Shift uses the same settings. The radius is shared with the other brushes.

## Edit behind a surface

Paint the outer wall with **マスク** (Mask), then press **隠す** (Hide). Switch to Grab or another brush to edit the exposed surface inside the cyan outline. **再表示** (Show) brings back the outer wall. Hiding affects only this view.

To mark the inside separately, keep the outer wall hidden and press **＋** to create a named mask. Paint the exposed inner wall. Use the dropdown to switch, rename or delete masks. Only the selected mask protects vertices from edits and AI proposals. Its edges appear gold in both wireframe modes. **クリア** clears just this mask. Project saves include all masks and the active selection.

The **選択・AI** panel has three sections. **編集** shows the current tool and mask list, **AI** contains requests and proposals, and **詳細** shows measurements and vertex coordinates. On phones in portrait mode the panel opens below the model. Closing the overlay keeps pinned views. **すべて解除** clears them and offers a separate undo.

## Optional AI collaboration

To copy just the model URL, click **AI接続URL** (or **AI** on narrow screens) next to **端末連携** in the PC header. Paste it into an AI chat on the same computer. Before you prepare a request, the agent can check the connection. Once you press **AI に渡す**, ask the agent in the same chat to check the request and submit a suggestion.

Paint **AI 範囲**, select **依頼へ**, add a note and click **AI に渡す**. This freezes a local snapshot. Expand **固定した依頼を確認** on the PC to review the note, editable area, hand edits and references.

On the PC, choose **AI → AI への依頼文をコピー** and paste the text into a chat with an agent that can run Node.js and access local HTTP on the same computer. The text includes the saved note, a short summary, the request URL and the path to [edit.cjs](../ai/edit.cjs). This helper retrieves the mesh, checks the agent’s changes and submits one proposal. Choose **接続URLだけをコピー** to share only the model URL. For each new request, press **AI に渡す** again and ask the same chat to check for the next request. Copy a new link after switching models or restarting the server. The editor does not automatically contact a model provider.

To pin a specific request, use **この依頼だけをコピー（CLI）** with this project open. Start with `node ai/cli.mjs get_brief REF` and use [readEdit](../ai/local.mjs) to process vertex arrays locally. See the [CLI and HTTP protocol](AI.md).

An agent can access the full mesh, notes and attached references. Only unprotected vertices in the requested region can move in a proposal. Check the data policy of your AI provider before sharing confidential work. **案を見る** previews a suggestion. **採用** accepts it and **却下** rejects it.

Optional phone and tablet pairing uses unencrypted HTTP. Use **端末連携** on a trusted private network only. End sharing on the PC when finished. Keep pairing QR codes, request references and project files out of public issues.

See the [Japanese manual](../README.md), [MIT license](../LICENSE) and [third-party notices](../THIRD_PARTY_NOTICES.md).
