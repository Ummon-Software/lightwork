# Lightwork (`lightwork.run`) — Unified Suite Architecture Plan (v2)

**Lightwork** (`lightwork.run`) is the creative and agentic productivity suite uniting **Morral**, **Guston**, and **Dematrixed**.

> **Revision note (v2):** Grounded directly against `origin/main` of `dematrixed`, `morral`, `guston-studio`, and `rune`, incorporating Claude Fable 5.2's architectural review. Key shifts from v1: plain OIDC relying-party auth (preserving Dematrixed's E2EE device crypto and opaque-session revocation), Universal Links (`https://lightwork.run/r/<app>/...`) over custom schemes, per-app local sockets instead of a SQLite-reading daemon, per-app blob stores with reflinks on explicit import, debounced composite-first Guston sync v1, types-only review vocabulary with a single state owner, MIT-clean repo split with zero Rune diamond dependency, and Guston-first onboarding.

---

## 1. Core Principle: Three Distinct Crafts, Zero Database Coupling

Do not merge the three apps into a monolith or a shared database. Each product retains its own craft, native Rune / SwiftUI experience, storage engine, and licensing (Dematrixed stays MIT and self-hostable; Morral stays closed source and hosted-only; Guston starts greenfield).

Follow the integration principle already established in `dematrixed/docs/modules.md`: **zero compile-time or database coupling between apps**. Lightwork connects them through five thin, explicit boundaries:

```text
         ┌─────────────────────────────────────────────────────┐
         │              MORRAL  (Input & Critique)             │
         │   References · Pockets · Web/Video Capture ·        │
         │   Magpie AI Sort · Voice + Ink Reviews              │
         └───────────────┬───────────────────────▲─────────────┘
                         │ refs, moodboards,     │ renders, cuts,
                         │ frames, style seeds   │ review requests
                         ▼                       │
┌────────────────────────────────┐     ┌───────────────────────────────┐
│     GUSTON  (Creation & DAG)   │────▶│  DEMATRIXED (Structure & Ops) │
│  iPad Sketches · Pixel Flow ·  │     │  Projects · Scripts · Shots · │
│  Node Graph · 3D · Shots/Takes │◀────│  Views · Templates · Hooks ·  │
│  Pinned Lineage ("Trace")      │     │  #Review Approvals · Agents   │
└────────────────────────────────┘     └───────────────────────────────┘
   ▲  briefs, shot specs, character             ▲
   │  properties, review feedback               │
   └────────────── LIGHTWORK BOUNDARIES ────────┘
   1. Plain OIDC Identity (id.lightwork.run — Relying Parties keep sessions & devices)
   2. Universal Links (https://lightwork.run/r/<app>/... + viewer-scoped embeds)
   3. Per-App Blob Stores (APFS/Btrfs reflinks on explicit import; authorized R2 copy)
   4. Per-App Local Sockets (resolve(uri) -> EmbedCard; no shared SQLite reader)
   5. Per-App MCPs + Enforced Server Grants (thin suite layer only after grants ship)
```

---

## 2. Canonical Naming & Boundaries Map

| Component | Name / Contract |
| --- | --- |
| Suite & landing domain | **Lightwork** — `https://lightwork.run` |
| Shared OIDC Identity Provider | `https://id.lightwork.run` (Authorization Code + PKCE; apps stay Relying Parties) |
| Canonical resource address | `https://lightwork.run/r/<app>/...` (Universal Links; `lightwork:` as in-app alias only) |
| Shared public MIT repo | `lightwork` — holds `id/` Worker + `crates/lightwork-uri` + `crates/lightwork-proto` (pure `serde`, zero Rune) |
| Local desktop embed RPC | Per-app `0600` Unix socket (`resolve(uri) -> EmbedCard`), enforcing each app's own auth & E2EE exclusion |
| Apple Keychain & App Group | `group.run.lightwork.suite` (phased migration from `group.app.morral.ios`; requires shared Team ID & macOS provisioning check) |
| Local blob storage | **Separate per-app data directories** (never `~/.cache`); APFS/Btrfs reflinks on explicit import |
| D1 federated identity key | `identities(provider = 'lightwork', subject = <lightwork_uid>)` inside each app's own D1 |

---

## 3. Layer 1 — Federated Identity (`id.lightwork.run`) Without Breaking Existing Crypto

### Why plain OIDC Relying-Party auth beats hot-path JWTs and a central device table
Dematrixed's E2EE private workspaces cryptographically bind `user_id` (16-byte UUID), `device_id`, and `bearerSha256` inside `verifyDeviceSelfSig` and `private_handshake.ts:304`, and its sign-out, token-revocation (`/internal/evict-token`, `evicted_at`), and device-eviction queues all depend on opaque sessions living in the same D1 as `devices`. Replacing those with 5–15 minute rotating JWTs or moving `devices` out of Dematrixed would break private-workspace security and discard working revocation machinery.

### Target Design
- **`id.lightwork.run` is a plain, standard OIDC Provider (Authorization Code + PKCE):**
  - Supports GitHub OAuth (PKCE), Apple OIDC, and Google OIDC (passkeys later).
  - Issues a canonical UUIDv4/v7 `sub` (Lightwork account ID) and standard OIDC ID tokens **only for sign-in** — never hot-path multi-app access JWTs.
  - **Single-audience tokens only:** Never mint a token with `aud: ["morral", "guston", "dematrixed"]`. Any token accepted by a relying party (especially a self-hosted Dematrixed server) must be strictly single-audience so no backend can replay it against another.
- **Each app stays an OIDC Relying Party:**
  - `api.guston.studio`, `api.morral.app`, `api.dematrixed.com`, and self-hosted `dematrixed-server` each keep their own `users` table (UUIDs), opaque sessions, `devices`, personal API tokens, revocation/eviction logic, and invite/plan entitlements.
  - Signing in via `id.lightwork.run` exchanges the OIDC code at the app's backend and issues that app's normal opaque session.
  - Add generic OIDC issuer configuration to `dematrixed-server` (currently hardcoded to Apple/Google verifiers in `auth.rs:463-484`) before onboarding Dematrixed.
- **Mandatory Account-Linking & Entitlement Policy (must be locked before migrating Morral/Dematrixed):**
  1. **Verified email only:** Never auto-link accounts on unverified or user-typed emails (e.g., Dematrixed's `handleGitHubCompleteEmail`).
  2. **Never auto-merge private-workspace owners:** Dematrixed accounts owning E2EE private workspaces cannot be silently merged because `user_id` is signed into device certificates. Link explicitly via signed-in account settings (`provider = 'lightwork'`).
  3. **Identity ≠ entitlement:** Having a Lightwork account does not bypass Morral's invite-code gate or app-specific plans.
- **Pragmatic SSO:**
  - **iOS / iPadOS / macOS:** Share the `id.lightwork.run` OIDC refresh credential via a shared Keychain Access Group (`group.run.lightwork.suite`), migrating cleanly from Morral's existing `group.app.morral.ios` / `app.morral.ios.shared`. Verify shared Apple Team ID and macOS provisioning profile requirements before enabling on macOS.
  - **Linux desktop:** Each app keeps its own credential store and explicit first-connect approval (preserving Dematrixed's `dmxl_` *Read only* local-socket approval — never an ambient daemon minting tokens for any local socket peer).
- **Onboarding order:** **Guston first (greenfield)** → **Morral second** → **Dematrixed last** (lowest risk, zero disruption to live E2EE device bindings).

---

## 4. Layer 2 — Universal Links (`https://lightwork.run/r/...`) & Viewer-Scoped Cards

### Why Universal Links beat a shared `lightwork://` custom scheme
On iOS and iPadOS, only **one** app can own a custom URL scheme — three apps claiming `lightwork://` collide. On Linux, Rune delivers scheme URLs as launch arguments to a new process rather than an in-process hook. And in Rune today, `DragItem` and `ClipboardContent` have no custom MIME types yet — plain `text/plain` URLs work everywhere immediately.

### Canonical Address Format
Use `https://lightwork.run/r/<app>/...` as the single canonical address (with `lightwork:` accepted only as an internal in-app alias):

```text
https://lightwork.run/r/dematrixed/ws/<ws_id>/node/<node_id>
https://lightwork.run/r/dematrixed/ws/<ws_id>/view/<view_id>
https://lightwork.run/r/dematrixed/ws/<ws_id>/review/<review_id>

https://lightwork.run/r/morral/bag/<bag_id>/pocket/<pocket_id>
https://lightwork.run/r/morral/bag/<bag_id>/thing/<thing_id>
https://lightwork.run/r/morral/bag/<bag_id>/thing/<thing_id>#t=00:14.2
https://lightwork.run/r/morral/bag/<bag_id>/review/<review_id>#m=3

https://lightwork.run/r/guston/studio/<studio_id>/painting/<painting_id>
https://lightwork.run/r/guston/studio/<studio_id>/sketchbook/<book_id>/page/<page_id>
https://lightwork.run/r/guston/studio/<studio_id>/graph/<graph_id>/take/<take_id>
```

- **Apple Universal Links (`/.well-known/apple-app-site-association`):** Maps `/r/dematrixed/*` → Dematrixed, `/r/morral/*` → Morral, `/r/guston/*` → Guston with zero scheme collision, and falls back gracefully to a web landing/preview page on browsers or uninstalled devices.
- **Dematrixed integration (aligned with `docs/modules.md`):** Do not modify `refs.rs` (which indexes 36-byte `[[uuid]]` internal node pairs identically across client, Postgres, and DO WASM). Store cross-app Lightwork links as **typed properties on a `#Reference` node** (or URL properties on `#Shot` / `#Asset` nodes).
- **Strict Privacy & Card States:**
  - **Private workspaces are excluded:** Dematrixed Private (E2EE) workspaces are never surfaced in cross-app embed cards, cross-app search, hosted MCP, or stored cross-app references.
  - **Viewer-scoped resolution:** Any link inside a shared Dematrixed workspace pointing to a Morral pocket or Guston studio resolves dynamically under the **viewing user's own credentials** — never from a stored server-side snapshot that could leak a closed pocket to collaborators.
  - **Explicit card states:** Every `EmbedCard` handles `loaded`, `deleted` (soft-deleted or Morral `bag.clear` epoch reset), `no_access`, and `offline`.

---

## 5. Layer 3 — Per-App Media Stores & Explicit Copy-on-Import

Do **not** pool all three apps into `~/.cache/lightwork/blobs` (cache directories are wipeable, risking data loss for offline upload queues like Morral's `BlobCache`, and a shared directory breaks per-app garbage collection such as Dematrixed's `prune_unreferenced_shared_blobs`).

- **Local storage:** Each app keeps its own content-addressed blob directory inside its durable `<data_dir>` (with its own GC and offline upload queue).
- **Zero-copy local import via reflinks:** When you explicitly import or copy an asset across apps on the same machine (e.g., pinning a Morral reference into a Guston graph), copy it into the destination app's blob store using filesystem copy-on-write reflinks (`FICLONE` on Linux/Btrfs, `clonefile` on macOS/APFS). Result: **zero extra SSD bytes and zero cross-app GC coupling**.
- **Cloud transfer (reference by default, copy on explicit "Keep a copy"):**
  - Default cross-app links reference the source URI (resolved with viewer auth).
  - When a workflow explicitly chooses **Keep a copy** (such as pinning a Guston graph input so deleting a Morral drop never breaks a shipped graph), an authorized server endpoint verifies **source read permissions**, **destination storage quota & file-size limits** (respecting Dematrixed's 50 MiB default file cap and per-app plan limits), and **billing/ownership**, then copies the blob into the destination app's R2 bucket.
- **Full SHA-256 keys & E2EE safety:**
  - Guston adopts full 32-byte SHA-256 digests for synced R2 blobs (distinct from its current 8-byte `Checksum.hexDigest` pixel integrity check).
  - Never expose plaintext SHA-256 hashes of Dematrixed E2EE blobs in server-readable metadata (avoids content-confirmation oracles).

---

## 6. Layer 4 — Guston Infrastructure & Sync v1 (Greenfield)

Build Guston on the proven Rust + Cloudflare Option 3 + UniFFI + Rune architecture of Dematrixed and Morral, while designing specifically for heavy raster/GPU packages (`ios/PLAN.md` Decision 1–2):

### Rust Workspace
- `guston-core` — pure Rust, zero I/O: studios, folders, sketchbooks, versioned **wire manifest DTO** (decoupled from rapid iPad internal `PaintingManifest.swift` format bumps — already at format 8), node-graph DAG, takes, pinned lineage records, ops, and deterministic sim tests.
- `guston-wasm` — compiled into Cloudflare SQLite Durable Objects (`StudioDO`).
- `guston-client` — local SQLite store, persistent outbox, WebSocket sync, durable local blob store, resumable R2 multipart uploader.
- `guston-ffi` — UniFFI `XCFramework` linked into `ios/GustonSketch`.
- `guston-mcp` — stdio + `--local` (plus optional hosted `/mcp` once grants ship).
- `guston-app` — Rune desktop app (Library window + Welcome window per the 30 Nov decision, composite preview via Rune `NativeSurface`, node graph, Compare, Trace, Takes, Keys).

### Guston Sync v1 (Debounced Composite-First, Lazy Layers)
`ios/PLAN.md` Decision 1 checkpoints on every undo, redo, fill, smudge, and transform — and layers are whole-layer LZ4 RGBA8 (64 MB raw at 4096², up to 8192²). Uploading layers on every checkpoint is unworkable, and desktop Rune cannot replay Metal `strokes.glog` tails or composite arbitrary Metal masks/blend modes in v1.

- **Debounced publish (idle / save / background):** On idle pause, explicit save, or app backgrounding, iPad `guston-ffi` publishes:
  1. Lightweight wire manifest (dimensions, layer summary, `checkpoint_rev`, `composite_sha256`, `thumb_sha256`) to `StudioDO` SQLite.
  2. **Flattened composite (PNG/WebP)** + thumbnail to R2.
- **Lazy background layer upload:** Compressed `.lz4` layers upload lazily in the background (for iPad-to-iPad continuity and backup) without blocking desktop preview or graph execution.
- **Single-writer + CAS conflict handling:** One writer per painting using Compare-And-Swap on `checkpoint_rev`. If two devices edit the same painting concurrently offline, the conflicting publish **forks cleanly to a new painting ID** rather than clobbering pixel layers.
- **Immutable "Trace" lineage:** Because iPad deletes superseded layer generations once a new checkpoint lands, **lineage pins the immutable flattened composite's full SHA-256 hash** (never a mutable `@rev=N`). R2 generation GC protects pinned lineage hashes and active downloads before sweeping superseded blobs.
- **Node-graph execution (v1 vs v2):**
  - **v1:** Cloud runners (Cloudflare Queues/Workflows + user Keys / OpenRouter / Fal / Replicate / ephemeral `boat.dev` VMs) with per-user run history.
  - **Deferred to v2+:** Local RTX/Metal GPU worker (`guston-worker-local` — requires strict collaborator trust isolation so shared studios cannot execute arbitrary workloads on your local GPU, plus cache isolation against poisoning), cross-user content-addressed run cache (requires model weights hash + node version + backend, accepting non-bit-reproducible GPU output), and a full Metal-to-wgpu layer/mask/blend compositor port in Rune.

---

## 7. Layer 5 & 6 — Per-App Local Sockets, Rune UX & Unified Review Vocabulary

### Local Desktop Resolution (No SQLite-Reading Daemon)
iOS and iPadOS have no background daemon (and iPad is Guston's primary surface), while Dematrixed already runs `<data_dir>/local.sock` (`0600`) with a single-writer `workspace.lock`.
- Each desktop app exposes a small, grant-checked **`resolve(uri) -> EmbedCard`** RPC on **its own local socket** (enforcing its own E2EE exclusion and auth checks internally; zero cross-app SQLite schema coupling).
- On iOS/iPadOS (or when a desktop peer isn't running), the client resolves `https://lightwork.run/r/...` via the owning app's authenticated HTTPS API using the viewer's session.

### Cross-App UX & Rune Prerequisites
- **Works today on all platforms:** Dragging or pasting a `https://lightwork.run/r/...` URL via `text/plain` works immediately in Rune on macOS, Linux, and iOS/iPadOS.
  - Paste/drop a Morral URL into Guston → creates a `MorralRefNode` (or mounts the pocket in Guston's **Sources** sidebar).
  - Paste/drop a Guston take URL into Dematrixed → renders a live visual card inside declarative Views (`Gallery`, `Board`, `Table`, `Calendar`).
  - Bind a Dematrixed `#Project` or `#Shot` URL in Morral or Guston → feeds art direction & brief properties to Magpie and Guston nodes.
- **Upstream Rune work (before rich native drag-out):** Rune's `drag_out` currently supports macOS and Windows only (`crates/rune/src/drag_out/mod.rs:32`), and `DragItem` / `ClipboardContent` lack custom MIME types (and Linux holds one clipboard format per write). Land Linux Wayland/X11 drag-out and custom MIME support upstream in `rune` before adding `application/x-lightwork-ref+json` rich drag-and-drop.

### Unified Review Vocabulary (`lightwork-proto`), Single Resolution Owner
Morral (`review_moments` keyed by `n` on immutable compiled manifests of pictured bag things) and Dematrixed (`#Review` / `#ReviewItem` UUID nodes with 5-state workflows and `own_writes`) share a vocabulary — `open | done | wont_do`, reply text, and normalized top-left `MediaPoint` coordinates — **not** a storage engine. Mirroring writes across two op logs creates split-brain.
- Put only the shared DTO types (normalized anchor pins, moment summary, `EmbedCard`) in `lightwork-proto`.
- Add a link property on Dematrixed `#Review` pointing to a Morral review URL (or Guston take URL).
- **Single source of truth:** Each review has strictly **one authoritative owner** of resolution state (Morral owns voice+ink moment resolution; Dematrixed links to it for workflow/approval state and `on_approve` hooks; Guston renders normalized pins/ink read-only over takes and composites).

---

## 8. Layer 7 — Agentic Architecture & Server-Enforced Creative Safety

### Keep Per-App MCPs Lean; Enforce Safety in Code, Not Prompts
Merging all three MCP servers into one monolith produces ~90 tools (24 in `dematrixed-mcp`, ~35 in `morral-mcp`, plus Guston) and a hosted multi-app gateway holding credentials for all three apps creates a confused deputy.
- **Keep per-app MCP servers** (`dematrixed-mcp`, `morral-mcp`, `guston-mcp`) and namespace colliding review tools (`request_review`, `list_reviews`, `get_review` currently exist in both Dematrixed and Morral).
- **Build real Morral grants & server gates first:** Wire `api_tokens.scopes_json` enforcement in `morral/cloudflare/src/auth.ts`, add a scoped token-creation endpoint, and put server-side gating on sensitive actions like `set_pocket_open` (currently a prompt convention, not an enforced server gate) before granting any cross-app or agent tokens.
- **Enforce Guston's "branch, never overwrite" in op validation:** Key write restrictions on `created_via` / actor identity inside `guston-core` op validation (matching Dematrixed's `own_writes` in `Grant::allows`). Hand-drawn painting layers reject in-place mutations from agent tokens — agents can only create graph branches, sibling non-destructive layers, or candidate takes.
- **Keep Rune headless visual proof:** Agents inspecting headless PNG renders across Dematrixed, Morral, and Guston works cleanly with Rune's existing headless runner.
- **Defer thin suite MCP & reactive event bus until per-app grants ship:**
  - If a suite MCP ships later, expose only **~6 high-level orchestration tools** (`lightwork_resolve`, `lightwork_trace`, `lightwork_open_review`, etc.) rather than wrapping 90 app tools.
  - Before turning on cross-app reactive pipelines, require **actor chains, hop limits, `skip_token_ids` loop prevention, and per-run spend caps**.

---

## 9. Repo Topology (MIT-Clean, Zero Rune Skew)

Dematrixed is **MIT** (`rune@becce375`) and Morral is **Proprietary** (`rune@f32e4375`), each with six `[patch.crates-io]` entries. A shared `lightwork-rune` crate pinning its own Rune rev would cause Cargo dependency diamonds and licence conflicts.

Start with **one small, public MIT repo (`lightwork`)**:

```text
lightwork/                   (Public, MIT-licensed)
  id/                        Cloudflare Worker + D1 for id.lightwork.run (OIDC + PKCE)
  site/                      lightwork.run landing + /.well-known/apple-app-site-association + /r/* fallback
  crates/
    lightwork-uri/           Pure Rust parser/builder for https://lightwork.run/r/... & lightwork: aliases
    lightwork-proto/         Pure serde DTOs: EmbedCard, card states, shared review anchor/moment types
```

- **Zero Rune dependency** in `lightwork` → preserves `< 1 MB` WASM size budgets, fast Cargo builds, and independent Rune upgrades per app.
- Any shared Rune UI helpers live upstream in `rune` / `rune-kit` rather than a competing third-party Rune wrapper crate.

---

## 10. Revised 4-Phase Build Roadmap

| Phase | Deliverables | Why This Order |
| --- | --- | --- |
| **Phase 1: Public `lightwork` Repo + Guston Foundation** | Stand up `lightwork` (MIT): `id.lightwork.run` plain OIDC Worker, `lightwork.run/r/*` Universal Links + AASA, `lightwork-uri`, `lightwork-proto`. Build Guston's backend (`guston-core`, `StudioDO`, `guston-ffi`, debounced composite-first sync + lazy `.lz4` layers, CAS fork-on-conflict, pinned composite SHA-256 lineage) and Rune Library window using `id.lightwork.run` from commit #1. | Zero risk to live Dematrixed/Morral users; Guston gets real cloud/iPad-to-desktop sync immediately on the right identity & URI primitives. |
| **Phase 2: Morral Onboarding & Server Grants** | Wire `api_tokens.scopes_json` enforcement, token-creation API, and server-side safety gates in Morral. Add `id.lightwork.run` OIDC login (preserving invite gating and verified-email policy). Mount Morral pockets in Guston's Sources sidebar via `https://lightwork.run/r/morral/...` + explicit reflink / authorized R2 copy. | Fixes Morral's missing grant enforcement before any cross-app token or agent automation touches it. |
| **Phase 3: Dematrixed Onboarding & Per-App Local Sockets** | Add generic OIDC issuer support to `dematrixed-server`, link `id.lightwork.run` explicitly (no auto-merge for private-workspace owners; private workspaces excluded from cross-app cards/search). Implement per-app `resolve(uri) -> EmbedCard` over local sockets, `#Reference` typed properties in Dematrixed, and viewer-auth card resolution. Land Linux `drag_out` + custom MIME upstream in Rune. | Protects Dematrixed's E2EE private-workspace crypto and revocation while delivering live cross-app embeds and rich drag-and-drop. |
| **Phase 4: Review Linking & Bounded Agentic Pipelines** | Link Morral voice+ink reviews from Dematrixed `#Review` (single resolution owner) and project normalized pins onto Guston takes/composites. Enforce `created_via` op validation in Guston. Optionally add a ~6-tool thin `lightwork-mcp` + loop-safe, spend-capped event pipelines and v2 local GPU worker. | Completes the full creative & agentic loop with real server-enforced safety invariants. |
