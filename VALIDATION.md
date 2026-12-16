# Validation — Codex-mobile 2.5.8

Date: 2026-12-16

- `npm run check` passes for the WebView application, bridge, runtime packaging and repository modules.
- `npm test` reports **120 tests, 114 passed, 0 failed, 6 skipped**. The session-switch regression test covers a cross-workspace resume while a target-thread event arrives before history is ready.
- `npm run runtime:check` passes Node.js, Bash, Git, ripgrep, Python, Codex, shebang relocation, Git worktree and native dependency-closure checks, followed by the full 120-test suite.
- `bash build.sh` produces `build/Codex-mobile-2.5.8.apk` with package `app.codex.termux`, versionCode 26 and versionName 2.5.8. APK ZIP integrity and Signature Scheme v2/v3 verification pass.
- The APK is **218,625,031 bytes**, down from 221,412,796 bytes in 2.5.7. Duplicate Git binaries are content-deduplicated, and an estimated 4 MB of npm/Python documentation and Python self-test modules are removed before compression.
- APK SHA-256: `b7520f94f99b091fec4a6d209a24ab7e5d5b3b1f49e6925210a2bb118a85aa92`.
- Signer certificate SHA-256: `b2bd12cf1256644a1bb5982c2c321ee16c361121e9c78b0947b33255b6e5dec4`. This build uses the local debug key and cannot overwrite an installation signed by a different certificate.

Runtime preparation reused the verified 2.5.7 Codex core and cached 33.95 MB Termux bootstrap archive because this build host no longer has the global Codex package directory.

---

# Validation — Codex-mobile 2.4.2

Date: 2026-12-08

Environment: Android 15 ARM64 / Termux, Node.js 24.22.3, Codex CLI 0.144.4 (`@sgwany/codex-cli-termux-zh` 0.144.4-zh.1).

Reproduction commands (package preparation downloads compiler dependencies):

```sh
node tools/runtime/prepare.cjs
npm run check
npm run check:screen
npm run check:notifications
npm test
PACKAGE_CHECK_COMMAND='pkg update -y && pkg install -y clang make' node tools/runtime/check.cjs --prepare-only --packages
CODEX_PACKAGE_TESTS=1 node tools/runtime/check.cjs --packages
bash build.sh
node tools/runtime/release.cjs
```

Historical 2.4.1 result: **83 passed, 0 failed, 0 skipped** under the relocated bundled runtime with the persistent package environment enabled. The 20 MB upload/download test passed exact SHA-256 comparison, and interrupted-upload cleanup passed in the combined test run. Evidence retained on the build device: `build/packages-full-241.log` and `build/packages-full-241.state.json` (exitCode 0; completed 2026-12-06T10:15:39.381Z). Tests using the shared dpkg database run serially. That release also passed JavaScript syntax checks, **14 Java screen-policy groups** and **6 native notification groups**. Build logs and caches are excluded from the public source archive.

Android APK compilation succeeded; APK Signature Scheme v2/v3 verification passed. The build emitted Java 8/deprecated-API warnings and no compilation errors. Build evidence retained on the build device: `build/standalone-build-241-final.log` and `build/standalone-build-241-final.state.json` (exitCode 0; completed 2026-12-06T10:14:30.556Z). Historical APK SHA-256 for that build: `dae84f97eb7463ee1da0eb9421a2b21ef2b9205c23394d2ea26852ee52ea7ea3`.

## Live execution output and Todo update — 2026-12-08

- Turns without a plan have one execution log, expanded by default while running. Structured plans show a Todo panel with one collapsible card per plan item; the current item is expanded, completed and pending items are collapsed, and each raw record stays with the Todo that owned it. Interim assistant text, reasoning, searches, commands, file changes and other tool records remain in their original event order. Late updates remain attached to their original item even after plan reordering, and new notes after the final Todo return to the main conversation. Whitespace and source text are retained, and long output scrolls with the main conversation.
- Process text uses a subdued 11.5 px monospace style. Final replies appear separately in the main conversation with 14 px body text and Markdown formatting. Checks compare the effective font sizes/colors and preserve literal HTML/Markdown inside raw process text while rendering final Markdown safely.
- The ordinary log collapses once when the turn ends, including interruption/failure; a final reply beginning does not close an active log early. Manual expansion after that boundary survives subsequent text, delayed tool updates and repeated completion events. Completed history restores collapsed; active history restores expanded. Retry notices remain in the log and fatal errors remain visible in the main conversation.
- Legacy messages without a phase remain in the live log until successful completion; only a trailing unphased assistant reply becomes the final answer. A note followed by tool activity stays in the log, and failure/interruption keeps partial unphased text in the process. Final-only turns hide the empty execution section, and late final metadata preserves already streamed text.
- `npm run check`, `npm run check:screen` and `npm run check:notifications` pass. `npm test` reports **100 passed, 0 failed, 7 skipped** across 107 tests, including **54 UI tests**. The seven skipped checks require the optional isolated runtime/package-test environment. Regression checks cover structured and text Todo plans, authoritative completed text and separate plan-item streams, history containing plan items, late updates after plan changes, double-clicking expanded Todo content to collapse it while preserving the manual choice, long Todo output beyond the previous 260 px limit, final-line text retention, full command streams beyond 100,000 characters, shorter completion snapshots, download links, stable ordering and per-turn collapse behavior.
- Android sources and resources were rebuilt with the current UI assets and the prepared 2.4.2 embedded runtime. The local APK is `build/Codex-mobile-2.4.2.apk`, also copied to `/storage/emulated/0/Download/Codex-mobile-2.4.2.apk`; the matching source ZIP and SHA-256 file are copied alongside it. Package `app.codex.termux`, versionCode 10, versionName 2.4.2; v2/v3 signatures use the original upgrade certificate.
- APK ZIP integrity, packaged source assets, native entries, runtime archive/bootstrap hashes, source ZIP and Download copies are checked by `tools/runtime/release.cjs`. Artifact sizes and SHA-256 values are recorded in `build/release-report.json` and `Codex-mobile-2.4.2-SHA256.txt`.
- The release APK is 220,978,620 bytes. SHA-256: `063d3e199d1337351fd688c70d995ffa4acca47efb85cb7ebcf0d24dcedd12a4`.
- JSDOM validates text retention and CSS, without measuring real layout or touch gestures. Installed-App scrolling, double-tap behavior and screen locking still require device verification. Structured plans received only through `turn/plan/updated` are not persisted separately, so process restart may restore an ordinary execution log instead of Todo grouping.

## Embedded runtime and execution folding

- Runtime manifest provides 178 command entries and 37 non-system shared-library mappings; aliases reuse packaged executables. The APK also carries the ARM64 PRoot loader.
- Node, Bash, Codex, Git, ripgrep, npm and npx start using the copied runtime. Python imports SSL, SQLite, ctypes, bz2, lzma, gdbm, readline and pip successfully.
- Validation sets a separate HOME/PREFIX, PATH containing only the relocated bin directory plus `/system/bin`, and LD_LIBRARY_PATH containing only bundled libraries. Existing Termux executables/libraries are not added to these search paths.
- Every packaged native dependency has a system-library exemption or a bundled mapping. Dynamic loader paths no longer name the original Termux prefix.
- Bash and Node launch scripts with an `/usr/bin/env node` shebang through the compatibility library. Git creates and inspects a local repository.
- Real Codex receives a simulated model tool call and executes bundled Node, Python, Git and npm; a generated file is checked for exact contents and the tool result is sent back to the simulated model.
- UI tests cover 30 command steps in one initially expanded execution log, raw commentary/reasoning/tool output, separate final replies, completion-triggered folding, historical restoration and failure records, interleaved text and commands, delayed item updates, stable step order, structured/text Todo cards, plan reordering and post-plan main-conversation output. Source nodes and streamed text remain addressable, and manual expansion after completion survives later updates.

## Persistent package environment

- Uses real Termux pkg/APT/dpkg. Upstream bootstrap `bootstrap-2026.11.29-r1+apt.android-7` is pinned to SHA-256 `a8f258ab7f34d004c58d82c816040c8829e274ca1d22bcb2dec4b0beaade5be1`. The build initializes it using the official second stage, updates its base packages and signed indexes through TUNA, audits dpkg, and repacks it. The resulting archive is hash-checked and initialized into a separate persistent directory.
- Bundled updated archive SHA-256: `f70359d2b066232f94257e6a813f09275d8262ce206d2a31296ff78d0334deea`; refreshed at `2026-12-07T15:21:24.071Z`. Runtime manifest fields distinguish the upstream hash from the repacked hash and record the repository, included indexes and package versions. Preparation completed successfully during the release build.
- A fresh temporary environment successfully extracts the updated archive, restores Unix file modes and symlinks, reuses the completed official second-stage configuration, and starts APT, dpkg, Git, Node, Python/SSL/pip and npm. This check starts without an existing package prefix; it is not an installed-APK first-launch test.
- New installations use `https://mirrors.tuna.tsinghua.edu.cn/termux/apt/termux-main` without disabling repository signature verification. The old default source migrates once with a backup; custom repositories and later mirror choices survive. Tests verify all three cases.
- The bundled prefix contains a verified InRelease index and ready status. A real automatic index refresh succeeds against TUNA, then a repeated call is throttled. The implemented policy refreshes in the background after startup, at most once per 24 hours after success, with at least one hour before retry after failure; existing indexes remain available. This does not silently upgrade every user-installed package.
- The guest `/data/data/com.termux/files/usr` is translated by PRoot to the private test package directory. It does not read the build device's installed Termux prefix through that guest path. APT reports version 2.8.4 and architecture aarch64; a signed repository InRelease index is present.
- Real repository installation of hello, make and the clang/LLVM/NDK dependencies completed. clang 21.1.8 compiles and runs C and C++ executables; Node launches clang, and Python launches the compiled executable.
- A locally built Debian package installs, runs its postinst, upgrades from 1.0 to 2.0, retains its version and executable after preparing the environment again, and stays removed after uninstall and another preparation. The package fixture explicitly sets Debian-compatible modes despite Android's private umask.
- Real Codex receives a simulated Responses model tool call, installs a missing repository package through its shell tool, executes the installed command and returns its output. No paid model endpoint is used.
- UI tests verify install/search/index update/upgrade/list/mirror commands, and reject empty package requests and command injection. Package directory, database and cache live outside the versioned bundled runtime.
- These results cover tested packages and the package-management mechanism; they do not certify every package or Android integration in the Termux repositories.

## Task progress, overlay and completion notifications

- Nine task-state tests cover real chat stages, structured/text Todo labels, separate plan-item streams and authoritative completion text, approval waiting, successful/failed/interrupted results, concurrent tasks, historical-event suppression, terminal completion deduplication, bounded replay and manual-stop attribution. Manual interruption is attached to the exact task before sending its stop request; a subsequently reported successful/failed result retains that attribution. Approval cancellation and terminal close/Ctrl-C are distinguished from natural interruption. Snapshots include the current Todo title for notifications, while omitting full plan text, command lines and file contents.
- The authenticated `/activity` endpoint works without a WebView connection, rejects requests without the local token, and does not expose command text. RuntimeService polls it independently of the Activity.
- JSDOM tests cover native preference synchronization, overlay enable/disable, permission and notification state, sound switching, and the settings entry points. The 2.4.1 checks additionally distinguish HyperOS native permission from the self-drawn fallback and avoid claiming a visible capsule when permission is unknown or channels are disabled. Codex-mobile branding, ZHAOZ1491 attribution and community-client disclosure are checked.
- The native implementation compiles against API 35. The opt-in TYPE_APPLICATION_OVERLAY capsule defaults to fixed top-center placement. A confirmed single tap toggles expansion; a double tap returns to the app without first toggling it. A cancellable 260 ms ValueAnimator interpolates window width/height, detail opacity/translation and corner radius. Expanded details show only one current-stage line, with no return/collapse buttons. Disabling fixed placement enables dragging; close disables the overlay. It shows actual stages and elapsed time, hides while screen-off/locked, and cancels active animations on removal. Visual smoothness and device gesture timing still require installed-APK verification.
- Xiaomi routing reads `notification_focus_protocol` independently of the Android SDK level. Protocols 2/3 use the native focus notification templates and local icon resources; Android 16+ also requests standard promoted ongoing notifications. Actual permission queries run on a worker thread, and notification/channel status is reported separately. Native notifications are enabled by default; the optional self-drawn fallback is disabled by default and is suppressed when native permission and the channel are available. Six Java groups check routing, the native envelope, consistent template/icon keys, quiet updates, standard fallback and label bounds. Actual Live Update promotion and native capsule appearance depend on the system and Xiaomi admission, and are not physically tested.
- Completion sound is enabled by default and selects a system notification channel; the disabled setting uses a silent channel. The service stores completion cursors, suppresses sounds for interrupted or manually stopped tasks, and avoids replaying completions from before service observation. Screen policy still receives natural interruptions, while manual endings are excluded from locking. These Android notification/overlay behaviors were reviewed and compiled, but not exercised through an installed APK's permission dialogs or actual sound output.
- Progress is based on chat task events and finite terminal-command lifecycles. Per-turn progress inside an indefinitely running interactive Codex TUI or Shell is not guaranteed.

## Task screen control

- All three screen options are disabled by default. KEEP_SCREEN_ON is applied only to a resumed, unlocked foreground Activity with tracked work when keep-on, auto-lock or dark-standby is enabled, and cleared when paused or work ends. This keeps auto-lock mode from timing out during active foreground work; a manual screen-off is honored. No screen-wake flags, keyguard dismissal or power-key interception are used.
- The main-thread TaskScreenController observes fresh task endings independently of notification permission. Auto-lock requires zero tracked active tasks, a new non-manual ending and an enabled option. If the idle interval is still short, it schedules the remaining time to the current SCREEN_OFF_TIMEOUT; later app/overlay interaction cancels and restarts that countdown. Starting new work cancels a pending lock, and a subsequent task completion can create a new one. Reading the setting never changes it; unreadable/zero settings disable the explicit lock request.
- Activity touch/key events, trusted WebView input, returning to the foreground and overlay interactions update a monotonic inactivity clock. The latest timestamp is applied before evaluating an observed completion to avoid an already-queued snapshot locking immediately after a user action. This observes only this app and its overlay, not touches in other apps.
- Chat interruption is marked before the core RPC, terminal close before termination, and Ctrl-C before PTY input. Real bridge/PTY tests cover a racing completed response, closing an active terminal and a Ctrl-C handler that exits successfully. Notification/core stop marks an explicit manual shutdown and clears screen state without locking. Natural bridge exit may use the same timeout policy; ordinary onDestroy cleanup never invents a completion or lock request. Abrupt process death cannot guarantee callbacks.
- Device-admin metadata requests only the force-lock policy. Authorization is requested through the Android system UI; denied requests leave the corresponding option disabled. Revocation disables auto-lock and standby while preserving the independent keep-screen-on option. Locking an already off/locked display is skipped. System force-lock may require PIN/pattern/password authentication afterward.
- Dark standby is a native low-brightness black foreground view, not display power-off. At tracked task termination its implicit lock follows the same system-timeout and manual-stop exclusions. A long press exits the current standby without stopping work; its implicit lock is cancelled for that batch, while an independent auto-lock choice remains effective. Original brightness and system UI are restored on exit/pause.
- A screen-off broadcast suppresses keep-on/dark presentation for the current task batch. Subsequent polling cannot re-enable it; a new batch resets temporary overrides. An optional, bounded PARTIAL_WAKE_LOCK keeps the CPU available while screen-managed tasks run, is renewed only during active observation, and is released on completion/service shutdown. It never turns on the display.
- Seventeen Java groups exercise the actual TaskPowerPolicy class with deterministic monotonic timestamps: defaults, timeout boundary, delayed lock after early completion, active-task suppression, cancellation when new work starts, failed-task timeout, interaction reset, concurrent tasks, historical snapshots, manual power locking, standby timing/dismissal, independent preferences, manual-stop exclusion in all modes, later natural completion after a separate manual stop, new-batch reset and invalid settings/clock regressions. These are policy tests, not on-device Android power/lock tests.
- Three added JSDOM tests cover screen-option opt-in and authorization refusal, authorization request/revocation with keep-on preserved, fixed/native capsule settings, and removal of the composer terminal shortcut. The bottom terminal tab remains available.

## File and directory validation

- Arbitrary binary, empty and Unicode files round-trip with exact content hashes; a real 20 MB stream exceeds the old 16 MB image-only limit.
- Duplicate filenames use separate upload directories; incomplete transfers are removed; upload directories cannot redirect writes through a symlink.
- Original bytes and filenames are retained. PDF and binary files remain downloadable even without text preview.
- Real compressed DOCX, XLSX shared strings/numeric cells, PPTX, ODT and EPUB test documents extract Unicode text. Malformed documents keep their original data and provide an extraction note.
- Additional directory grants are persistent and canonicalized. The app enforces read-only versus writable access for editing, download boundaries and revocation.
- Real installed Codex reads additional writable roots from its actual runtime config.
- Post-turn snapshots register generated PDF/XLSX output; normal file browsing supports every downloadable format.
- JSDOM checks arbitrary file picking, attachment path/preview handoff to a turn, transfer progress and send gating, binary downloads/Save As, output cards, local file links and directory authorization.
- Android sources compile against API 35. Transfers use ContentResolver streams and MediaStore Downloads / ACTION_CREATE_DOCUMENT; directory selection uses ACTION_OPEN_DOCUMENT_TREE and maps known storage-provider paths.

## Third-party provider validation

- Provider CRUD, selection, restart persistence and optimistic revision checks.
- Private state file `0600`, parent directory `0700`; no key in list/status responses or core command arguments.
- Existing `config.toml` is preserved. Provider settings are injected as runtime overrides and keys as environment variables.
- Editing with a blank masked key preserves it; replacement and explicit clearing are tested.
- Model discovery uses the supplied/saved Bearer key, deduplicates IDs and reports authentication failures without echoing keys.
- HTTP redirects are not followed with credentials.
- Provider changes are blocked while a chat turn is running.
- Actual installed Codex reads the selected provider and model from runtime overrides.
- Actual installed Codex completes an ephemeral chat against a local mock Responses server. The server verifies the selected model and Bearer key; the app receives the streamed assistant message and completed turn. This sends no request to a paid model service.
- JSDOM checks adding/editing, key masking/clearing on close, model discovery and manual fallback, switching/deleting, and stale change-event handling during new work.

## Existing functionality

Checks cover local service authentication, canonical project boundaries, Unicode text, conflict detection, file permissions, configuration backup, event polling, PTY input/resizing/Ctrl-C, installed core initialization and session listing, original Codex rendering through a real xterm parser, UI navigation/chat/history/models/approvals/file saving and command argument forwarding.

## Build and limits

The release pipeline compiles the APK with aapt2/javac/D8 and signs with the same local debug key as previous releases. Package `app.codex.termux`, label `Codex-mobile`, versionCode 10, versionName 2.4.2, ARM64, minSdk 26, targetSdk 28. Upgrade uses local bridge revision 10. The manifest declares an unexported app-owned RuntimeService, SYSTEM_ALERT_WINDOW, POST_NOTIFICATIONS, POST_PROMOTED_NOTIFICATIONS and WAKE_LOCK, plus the BIND_DEVICE_ADMIN-protected force-lock receiver. It has no Termux RUN_COMMAND permission. Expected signing certificate SHA-256: `9a88e343b1d9da935f05ac8dc54317609eeced5de7307086048aa4e6ef9fd2ff`. Integration and release attribution: ZHAOZ1491.

The release validator checks APK ZIP integrity, apksigner verification, package/version/label metadata, the upgrade certificate, native entries and source assets. It also reads the compiled device-admin XML and requires exactly the force-lock policy, plus the protected receiver and screen/progress manifest permissions. It compares the APK's complete runtime-data archive with the prepared archive and verifies the nested updated bootstrap against its manifest SHA-256. Publication output and hashes are recorded in `build/release-report.json`; final build evidence is in `build/standalone-build-241-final.log`.

Actual external service accounts, vendor-specific Responses differences and the Android installation/permission-dialog touch flow are not validated by the local tests. OpenAI Responses compatibility is required; other vendor protocols are not translated in this release. Model-list success does not prove Responses compatibility.

The isolation tests still run under the build environment's UID. Installation, first extraction and native-library loading under the app's own UID, Android system picker/MediaStore/all-files permission dialogs, device-admin activation/revocation and actual lock/unlock, real screen-timeout/input behavior, brightness and screen-off behavior, overlay animation/single-double tap/fixed/drag interactions, native capsule promotion, notification authorization and audible output, and service lifecycle have not been exercised on an installed copy by these terminal checks. Notification sound depends on system permissions, channel settings, volume and Do Not Disturb. The foreground service is implemented and compiles, but background survival under vendor battery restrictions is not claimed.

No PDF/OCR parser is bundled by default. PDF text extraction can use an installed poppler package; OCR requires another suitable package. Audio/video, legacy Office files, encrypted archives and other binary formats are transferred unchanged; semantic parsing depends on available tools. Directory access uses this app's permissions and cannot bypass Android restrictions on other apps' private storage. Old Termux account/project data is not automatically imported. Output auto-discovery is bounded; manual file browsing/download remains available. This is a legacy-target, debug-signed APK for direct installation, not a Play Store submission.

PRoot provides path compatibility, not root access or a complete Linux distribution. Packages requiring Termux:API or another Android plugin, privileged operations, unavailable hardware/graphics services or another CPU/libc are not guaranteed. New package installation requires network access and storage; first bootstrap setup uses the bundled archive. Package state is designed to persist across sessions and APK updates, but an installed-APK upgrade under the app's own UID has not been exercised here.

Deliverables: debug-signed APK and source ZIP. User provider data, keys, conversation databases, core binaries, node_modules, build keystore and build caches are excluded from the source archive.
