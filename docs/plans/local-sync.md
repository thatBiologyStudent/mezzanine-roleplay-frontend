# Local sync between FolioRP clients (plan)

Status: implemented, not yet tested on real devices (waiting for the Windows build).

## As built (differences from the plan below)

- **Code:** `src/services/sync/` (clock, hooks, changes, crypto, protocol, transport, state,
  runtime), `src/components/modals/SyncPanel.tsx` (Settings → Devices & Sync), and
  `src-tauri/src/sync.rs` (desktop-only HTTP host using `tiny_http`).
- **Discovery:** no mDNS, because Android often drops multicast. "Find PC on this network" asks
  every address on the phone's /24 for `/hello` instead (a few seconds). Typing the address by
  hand also works. If the PC's IP changes, the phone rescans and finds it again by device id.
- **Pairing:** a one-time 20-character code shown on the PC (valid for 10 minutes and one
  device). No QR code yet.
- **Encryption:** AES-256-GCM via WebCrypto rather than ChaCha20, entirely in TypeScript. The
  Rust server only forwards opaque bytes to the webview.
- **Reset or restore** runs "quietly": it deletes on this device only, and the device receives
  everything back on the next sync. A new "epoch" makes clients resend everything to a reset PC.
- **Starter content** is stamped as the oldest possible version, so a freshly installed phone
  never overrides the PC's settings or brings back starter cards you deleted.
- **Tests:** `src/services/sync/sync.test.ts` runs 2–3 in-memory devices against each other
  (fake-indexeddb).

## Testing on real devices (to do)

1. On Windows, open Settings → Devices & Sync, turn on "Host sync", allow the firewall prompt,
   then press "Add a device".
2. On the phone, open the same tab, tap "Find PC on this network", enter the code and press Pair.
3. Edit on both sides, wait about 30 s or press "Sync now", and check the results.
4. Large library: watch the time the first sync takes, and the image transfer.


## Goal

The Windows desktop app and the Android app sync cards, chats, lorebooks, personas, memories,
images and settings over the home network. Nothing goes through a cloud service.

## Where things stand today

- All data lives in IndexedDB through Dexie (`FolioRP_DB`, version 2). It has 8 tables: cards,
  chats, messages, memories, personas, mediaBlobs, settings and lorebooks.
- Every id is a UUID string, so records from different devices never collide.
- cards, chats, messages, memories and lorebooks have `updated_at`.
- personas and mediaBlobs only have `created_at`. The settings record has neither.
- Deletes are hard deletes, at about 21 call sites. Nothing records a deletion, so another device
  can't learn about it.
- `services/backup.ts` already serialises everything, including blobs as base64. It is a useful
  reference for the record shapes, but it can't drive sync because it always does a full dump.
- On Android, HTTP goes through `tauri-plugin-http`, which runs reqwest in Rust. A phone can
  reach a desktop on the LAN without touching Android's cleartext-traffic policy. Verify this
  early, in phase 2.

## Design

### Topology

- **The desktop hosts.** The Windows app runs a small sync server inside the Tauri Rust process,
  and phones and other desktops connect to it as clients.
- **Why not phones:** Android can't keep a server alive in the background, so phones never host.
- **Several clients:** every client syncs with the host, and the host relays changes. That
  covers a phone plus a second desktop without any device-to-device mesh.

### Discovery and pairing

- **Finding the host:** the host announces `_foliorp._tcp` over mDNS (Rust crate `mdns-sd`).
  You can also type in the IP and port by hand, for networks that block multicast.
- **Pairing, done once per device:**
  1. The host shows a QR code and a 6-digit code.
  2. The client scans or types it.
  3. The two devices exchange device ids and names, and agree a 256-bit shared secret using
     SPAKE2, or a plain random secret carried in the QR code.
- **Encryption:** every request after pairing is encrypted and authenticated with
  ChaCha20-Poly1305, using a key derived from that secret. This matters because sync carries
  chats and API keys over plain LAN HTTP. Avoiding TLS means no certificates to manage.
- **Revoking:** paired devices are listed on both sides, and either side can revoke one.

### Data groundwork (Dexie version 3)

- **Timestamps and sync fields:** every syncable record gets
  - `updated_at` (added to personas, mediaBlobs and settings);
  - `hlc`, a hybrid logical clock string, so clocks that disagree across devices can't make an
    older edit win;
  - `origin`, the id of the device that made the change;
  - `seq`, a local counter (indexed) that makes "what changed since X" a cheap query.
- **Automatic bookkeeping:** Dexie hooks (`creating`, `updating`, `deleting`) on every syncable
  table set these fields. The hooks also write a tombstone `{table, id, hlc, seq}` into a new
  `tombstones` table on delete. None of the 21 delete sites change.
- **Backfill:** the version 3 upgrade fills these fields in for existing data, with `hlc` taken
  from `updated_at` or `created_at`.
- **Settings split:** settings divide into synced and device-local parts.
  - Synced: providers, saved models, task models, sampling, prompts and the spicy options.
  - Device-local: anything about this device's screen or hardware.
  - Provider API keys sync behind an explicit "Sync API keys" toggle, which is open question 2.
  - `localStorage` flags such as `foliorp.wizardStaged` stay local.

### Merge rules

| Data | Rule |
| --- | --- |
| messages | Last writer wins per message (by HLC). Messages from both sides all survive because the chat is a tree (`parent_id`): if both devices continued the same chat offline, you get two branches you can swipe between, and nothing is lost. |
| chats | Last writer wins on the metadata. Leave `active_leaf_id` and `active_children` alone unless they point to messages that don't exist. |
| cards, lorebooks, personas | Last writer wins. If both sides edited the same card since the last sync, the losing version is kept as "<name> (conflict copy)" and noted in the conflict log. |
| memories | Last writer wins. |
| mediaBlobs | Never change once written, so they need no merge. Synced by id, and transferred only when the other side is missing them. |
| deletes | A tombstone beats any edit with an older HLC. Tombstones are kept for 90 days, then purged. |

Don't sync a message while its reply is still streaming. Mark it local-only until it is done.

### Protocol

Plain HTTP on one port, encrypted as described above. Requests are batched, at most 500 records
or about 2 MB each.

| Request | What it does |
| --- | --- |
| `GET /hello` | Returns device id, name, app version and schema version. If the schema versions differ, sync stops with a message to update the app. |
| `POST /pull {cursor}` | Returns records and tombstones with `seq > cursor` from the host, plus the new cursor. Repeat until done. |
| `POST /push {changes}` | Applies a client's changes using the merge rules and returns the conflicts. |
| `GET /blob/:id`, `PUT /blob/:id` | Streams image bytes. Blobs are fetched lazily, only for ids the other side is missing. |

Each device stores a cursor per paired device. One sync round is: push local changes since the
last push, then pull until empty, then fetch any missing blobs.

### Rust side and the bridge to the app's data

The data lives in the webview's IndexedDB, not in Rust, so the Rust server has to pass requests
through to the app's JavaScript:

1. The server (axum, on Tauri's own tokio runtime) receives a request.
2. It emits a `sync-request` event to the webview, tagged with a request id.
3. The JavaScript side handles it with Dexie and answers through a `sync_respond` command.
4. A oneshot channel keyed by that request id completes the HTTP response.

Blobs travel the same way, in chunks.

The other option is to move storage to SQLite in Rust. That would be a large rewrite, so I
recommend the bridge.

New Rust commands:
- `sync_server_start` and `sync_server_stop`
- `sync_local_addresses`
- `sync_respond`
- the pairing and encryption helpers

Windows asks once for firewall permission the first time the host starts.

### Sync engine (TypeScript)

New module `src/services/sync/`:
- `hlc.ts`: the hybrid logical clock.
- `changes.ts`: collects changes since a cursor and applies incoming changes using the merge
  rules.
- `transport.ts`: an interface with two versions, HTTP for real devices and in-memory for tests.
- `engine.ts`: runs a sync round and owns retries and status.

The engine never talks to Rust directly. That keeps it testable in Node, which is how the
existing wizard tests already run.

### UI

A new "Devices & Sync" section in Settings:
- This device's name.
- On desktop: a "Host sync on this network" switch, plus the QR code and 6-digit code for pairing.
- On phone: "Find desktop", a code-entry box and a field for typing an IP by hand.
- Paired devices, with last sync time and a revoke button.
- A Sync now button.
- The "Sync API keys" toggle.
- The conflict log.

Elsewhere in the app:
- A small sync status dot in the header: idle, syncing, offline or error.
- Automatic sync on app start and on resume, every 30 s while the host can be reached, and a few
  seconds after a local change (debounced).

## Phases

1. **Groundwork.** Dexie version 3 with hooks, HLC fields, tombstones, backfill and the settings
   split. No visible change, and it can land before the Windows build. Tests: the hooks stamp
   records, deletes leave tombstones, and the upgrade backfills old data.
2. **Engine.** Merge rules, cursors and the in-memory transport. Tests run two Dexie databases
   (fake-indexeddb in Node) against each other and cover:
   - offline edits on both sides;
   - one side deletes while the other edits;
   - branching chats;
   - conflict copies;
   - blobs that only one side has.
3. **Host and transport.** The Rust server, the event bridge, mDNS, pairing and encryption.
   Verify phone-to-desktop over Wi-Fi, including that the phone can reach the desktop's LAN IP.
4. **UI.** Settings section, status dot, auto-sync and conflict log.
5. **Hardening.** Large libraries (thousands of messages, hundreds of MB of images), batch
   resume after a dropped connection, a schema-version guard, and tombstone purging.

Phase 1 alone is useful, because it also makes the full backup import able to merge instead of
overwrite. Phases 3–4 depend on the Windows build existing.

## Open questions

1. Should only the desktop host, or should any desktop be able to host? The plan assumes one
   desktop host.
2. Should provider API keys sync by default? The plan assumes off by default, with a toggle.
3. Is syncing over the internet ever wanted (Tailscale or a relay)? It is out of scope here, but
   the HTTP-plus-pairing design works over Tailscale unchanged.
4. Should conflict copies apply to cards only, or to chats' metadata too?
