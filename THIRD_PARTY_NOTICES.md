# Third-party notices

## Bundled Codex core

- OpenAI Codex: https://github.com/openai/codex — Apache License 2.0.
- Codex Termux port: https://github.com/DioNanos/codex-termux — Apache License 2.0.
- Simplified Chinese build: `@sgwany/codex-cli-termux-zh` version `0.144.4-zh.1`.
- The APK contains this Android/Bionic core and its C++ runtime. The alternative `@mmmbuto/codex-cli-termux` lookup is retained only for developer-mode compatibility; it is not separately bundled.

This is an unofficial community integration. It is not an official release of, or affiliated with, OpenAI, DioNanos, or the Chinese build maintainer. OpenAI, Codex, and related names may be trademarks of their respective owners.

Application name: Codex-mobile. Integration and release: ZHAOZ1491. This attribution does not replace the authorship or licenses of bundled components.

## Bundled Android runtime

Runtime inputs are redistributed Android ARM64/Bionic builds from the Termux project and the core package above. ELF RPATH/RUNPATH values are changed to `$ORIGIN`; the application adds its own path/shebang compatibility library. Termux itself is not required on an end user's device.

- Node.js 24.22.3 — https://nodejs.org/ — MIT and bundled dependency notices.
- npm 12.2.3 — https://github.com/npm/cli — Artistic-2.0 and component licenses.
- Python 3.14.10 — https://www.python.org/ — PSF license and included component notices; pip 26.3 uses MIT.
- Git 2.56.1 — https://git-scm.com/ — GPL-2.0.
- ripgrep 16.0.0 — https://github.com/BurntSushi/ripgrep — MIT / Unlicense.
- GNU Bash, coreutils, grep, sed, gawk, tar, findutils, gzip and patch — https://www.gnu.org/ — GPL licenses, with the specific texts supplied alongside the runtime.
- util-linux `script` — https://github.com/util-linux/util-linux — component-specific GPL/BSD/LGPL notices.
- curl, Info-ZIP unzip, bzip2 and XZ/liblzma retain their own licenses and notices.
- Shared dependencies include OpenSSL, ICU, LLVM libc++, c-ares, SQLite, zlib, readline, ncurses/panel, iconv, PCRE2, GMP/MPFR, Android support libraries, ACL, curl/HTTP libraries, SSH2, expat, libffi, gdbm and zstd. Consult the actual native-library mapping in `runtime-manifest.json`; the additional license-text catalog does not imply that every package named by a license file is bundled.

Termux build recipes, patches and upstream source archive references are published at https://github.com/termux/termux-packages/tree/master/packages. The repository is https://packages.termux.dev/apt/termux-main/. Package versions used by the downloaded inputs are recorded in `runtime-manifest.json`. The app's runtime preparation script contains the exact selection and modification steps. These application sources are not the full corresponding source distributions of all third-party executables; those components retain their own source-distribution obligations.

The APK's runtime data contains `licenses/`, the Codex LICENSE/NOTICE, common license texts, available per-package notices, and licenses within npm/Python. The application source ZIP includes a copy under `third-party-licenses/` and the runtime manifest. The app's Apache-2.0 license applies to its integration code, not to all bundled components under a single license.

## Persistent package environment (2.4.2)

- Official Termux bootstrap: `bootstrap-2026.11.29-r1+apt.android-7`, ARM64 asset `bootstrap-aarch64.zip`, from https://github.com/termux/termux-packages/releases . Pinned SHA-256: `a8f258ab7f34d004c58d82c816040c8829e274ca1d22bcb2dec4b0beaade5be1`. The exact download endpoints are in `tools/runtime/package-environment.cjs` and the runtime manifest.
- Codex-mobile configures the TUNA mirror at `https://mirrors.tuna.tsinghua.edu.cn/termux/apt/termux-main`, updates and audits the base prefix with the real package tools, and repacks it with signed indexes, symlinks and file-mode metadata. This is a locally updated derivative of the pinned upstream archive, not the unchanged upstream asset. `tools/runtime/update-bootstrap.cjs` records the preparation steps. Runtime manifest fields `upstreamSha256`, `sha256`, `repository`, `refreshedAt` and `packages` identify both inputs and output. The cached base archive used for this release was refreshed at `2026-12-07T15:21:24.071Z` with SHA-256 `f70359d2b066232f94257e6a813f09275d8262ce206d2a31296ff78d0334deea`.
- The bootstrap preserves its component copyrights, package database, APT keys and per-package notices. It includes APT, dpkg and Termux's pkg/termux-tools plus their required base packages; their individual GPL/BSD/MIT and other notices remain in the extracted prefix's `share/doc`, `share/LICENSES` and package files.
- Termux PRoot 5.1.107.104 and ARM64 loader — https://github.com/termux/proot — GPL-2.0. The loader and launcher are bundled native files, not downloaded executable code at startup.
- libtalloc 2.5.0 — https://talloc.samba.org/ — LGPL; libandroid-shmem 0.7 — https://github.com/termux/libandroid-shmem — BSD-3-Clause.
- Newly requested software is fetched by APT from the user's configured Termux repositories, verified and installed under this app's own UID. Clang/LLVM and other large development packages used in validation are not automatically bundled merely because they were installed in the build device's test prefix.

PRoot provides path compatibility and does not grant root or another application's Android permissions. Termux and Termux:API are separate projects; no affiliation or complete Android-plugin compatibility is implied. Upstream recipes and sources retain their own license obligations; this application source archive alone is not a full corresponding-source archive for the entire bootstrap.

## Bundled terminal frontend

- `@xterm/xterm` 5.5.0 — https://github.com/xtermjs/xterm.js — MIT.
- `@xterm/addon-fit` 0.10.0 — same project — MIT.
- Full MIT license: `app/src/main/assets/XTERM-LICENSE.txt`.
- JavaScript and CSS files were retrieved from the published npm packages via jsDelivr / unpkg and are bundled for local use.

## Development dependencies (not bundled in the APK)

- JSDOM 26.1.0 — MIT.
- `@xterm/headless` 5.5.0 — MIT.
- Their dependency versions and licenses are available in `package-lock.json` and the corresponding npm distributions.

The application integration code is licensed under Apache-2.0; see `LICENSE`.
