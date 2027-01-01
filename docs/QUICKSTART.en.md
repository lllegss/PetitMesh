# PetitMesh

[日本語の使い方](../README.md) · [MIT license](../LICENSE) · [Third-party notices](../THIRD_PARTY_NOTICES.md)

PetitMesh is a lightweight 3D editor that runs locally in your browser. Make a rough edit, paint the parts you want an AI to refine, then compare its proposal on the same mesh. You decide what to keep. Manual editing works without an AI account or Python.

## Start the editor

You need Node.js 22 or later, npm and a browser with WebGL 2. Download the repository and extract it to a writable folder. On Windows, double-click **START.cmd**. The first launch downloads the dependencies from npm. To start from a terminal, run these commands in the project folder.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm start
```

Open the local URL printed in the terminal. Leave the server running while you work. Windows is the primary tested platform. The terminal entry point is available on macOS and Linux.

The console and desktop editor show the running port. You can minimize the console. Save your work before stopping the server with Ctrl+C. Run `node server/start.mjs --status` to check the local server without starting it. The default address is http://127.0.0.1:9343/. Save your work and close older versions before starting an update.

The editor starts in Japanese for Japanese browsers and English otherwise. Use **EN** or **JA** in the header to switch. Each browser remembers the setting for that address. Switching reloads the page. Finish any curve and save your project before switching to keep draft notes, reference alignment and views.

## Try it in one minute

Click **?** in the header for shortcuts, brushes, shaping, AI requests and device pairing. Hover over a tool for a quick tip. The **?** beside **AI request** opens the six-step AI guide directly. Close help with **×** or Esc to return to your work.

1. Use **Grab** to drag the sample surface. Hold Shift to lock horizontal or vertical movement. Drag the background to orbit and scroll to zoom.
2. Toggle **Solid** and **Wire** above the viewport. Enable both to draw edges over the surface. Open **Settings** for lighting, sections, silhouettes and displacement.
3. Drag in an OBJ, STL or uncompressed triangle GLB. Check the units and up axis. Use a static mesh without rigs, animation or morph targets. Import limits are 48 MiB, 500,000 vertices and 1,000,000 triangles. For fine edits on large models, try a small brush in Solid view. Sections, displacement and AI comparisons require more resources.
4. Open **Projects** and choose **Save new**. Projects are stored under `projects/` on this computer. **Model → Export** writes the working mesh. Keep your source files. Unsaved work, undo history, requests and pending proposals expire when the server stops.

## Shape and smooth

- **Inflate** and **Deflate** push the surface out or in. Start a stroke with Ctrl to reverse the effect or Shift to smooth. On touch screens choose a brush directly.
- **Smooth** averages nearby vertices. Its settings button also offers curvature preservation, flattening and vertex relaxation. The strength is independent of the other brushes. Shift uses the same smoothing settings.
- **Curve** lets you trace a strip of the surface, then move white points or draw a target line. **Round** softens corners. Press Enter to apply or Esc to cancel.
- **Mask** protects the surface you paint. Click **Hide** to reach the inside of a mesh. Click **Show** to bring the hidden faces back. Use **＋** to create a separate mask. Only the active mask protects vertices from manual and AI edits.
- **Images** opens references. Mark a point or drag out a crop. Overlay it on the mesh, adjust the alignment or pin a view to compare while you work.

The main light follows the camera. Under **Settings → View & light**, click **Reset front light** to light the front of your current view.

## Ask an AI for a proposal

Use an agent such as Codex that can run Node.js and reach the editor’s local HTTP server on the same computer. A remote chat alone cannot reach this computer’s loopback address.

1. Choose **AI area**, paint a region blue, click **Request** and describe the change. Use **Add region** to give other areas separate instructions. Optionally attach a snapshot or reference.
2. Click **Prepare request**. This freezes a snapshot on your PC. **Review saved request** shows what the agent can use.
3. Click **Copy AI prompt** and paste it into your AI chat. The prompt includes the note, a selection summary, a request URL and the location of the [Node.js helper](../ai/edit.cjs). Check the text before sharing.
4. Under **Proposals**, click **Preview**. Compare **Request** with **AI result**, adjust the blend amount and choose **Accept** or **Reject**. Only accepting changes the mesh.

For a shorter handoff, click **AI link** next to **Pair device** in the header. Paste the link into the chat and ask the agent to check it. Before you prepare a request, the link reports that it is waiting. After each new request, ask the same chat for a proposal. The agent must check the link again. Copy a fresh link after switching models or restarting the server.

With the project folder open in your agent, **Copy this request only (CLI)** pins a specific request. An HTTP client can request instructions in English by sending `Accept-Language: en` when it reads the model link. See the [CLI and HTTP protocol in Japanese](AI.md).

**Privacy** — PetitMesh does not contact an AI provider automatically. An agent can read the full mesh, notes and attached references. Only unprotected vertices in the requested area can move in a proposal. Check your provider’s data policy before sharing confidential work.

## Pair a phone or tablet

On the PC, click **Pair device** and start sharing. Scan the QR code on the other device or enter the displayed address and eight-digit code. Use one finger to edit, two fingers to pan or zoom, and drag the background to orbit. Each screen has its own camera. Save and export from the PC.

Pairing uses unencrypted HTTP. Use it only on a trusted private network. Stop sharing on the PC when finished. Keep pairing codes, AI links, screenshots of private models and project files out of public issues.
