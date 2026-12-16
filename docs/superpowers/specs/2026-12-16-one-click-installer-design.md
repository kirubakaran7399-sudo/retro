# Design: One-Click Windows Setup Installer & Single-Asset Release (`v0.1.3`)

**Date:** 2026-12-16  
**Target Version:** `0.1.3`  
**Status:** Approved  
**Scope:** `apps/pos/package.json` (`build.win`, `build.nsis`, packaging scripts), `README.md`, `.github/workflows/release.yml` (verified compatible), and `apps/pos/src/main/services/updateService.ts` (verified no breaking changes required).

---

## 1. Problem & Goal

Through `v0.1.2`, releases shipped **two** Windows executables (`The-Retro-Cafeteria-POS-Setup-<version>.exe` and `The-Retro-Cafeteria-POS-Portable-<version>.exe`), and the Setup installer used an assisted multi-step wizard (`oneClick: false`, `allowToChangeInstallationDirectory: true`) where users could also pick an All-Users (`perMachine`) install.

This created three practical problems for café counter deployments:
1. **Wrong download choice:** Non-technical users frequently downloaded the Portable `.exe` by mistake, losing auto-updates (`updateService.ts` disables updates when `PORTABLE_EXECUTABLE_DIR` is set), Start Menu/Desktop shortcuts, and standard Windows Apps uninstallation.
2. **Multi-step wizard & UAC friction:** Assisted NSIS setup required clicking through directory/install-mode prompts and triggered Windows UAC elevation when installed per-machine.
3. **Unnecessary maintenance surface:** Building and uploading both Setup and Portable artifacts doubled release upload size (~240 MB) and increased support confusion.

**Goal for `v0.1.3`:** Ship a **single Windows Setup `.exe`** (`The-Retro-Cafeteria-POS-Setup-0.1.3.exe`) with a **1-click per-user NSIS installer** (no UAC, Desktop + Start Menu shortcuts, auto-launch after install, 1-click uninstall from Windows Settings → Apps) that **strictly preserves all café data** in `%APPDATA%\@retro\pos\`.

---

## 2. Approaches Considered

| Criterion | Approach A: Setup `.exe` Only (`oneClick: true`, `perMachine: false`) — **Selected** | Approach B: Keep Setup `.exe` + Portable `.exe` |
| :--- | :--- | :--- |
| **User download UX** | One unambiguous `.exe` asset on GitHub Releases; impossible to pick the wrong build. | Two ~120 MB `.exe` files; clients frequently pick Portable and lose updates/shortcuts. |
| **Install & UAC** | Double-click → installs immediately into `%LOCALAPPDATA%\Programs\` with zero wizard clicks and no UAC prompt. | Assisted wizard asks install scope/folder; Portable extracts to `%TEMP%` on every launch. |
| **Auto-Updates** | Every user runs the NSIS Setup build, so `electron-updater` (`latest.yml` + `.blockmap`) works for 100% of installs without UAC. | Portable builds hit `PORTABLE_EXECUTABLE_DIR` (`state: 'unsupported'`) and never auto-update. |
| **Uninstall & Data Safety** | Standard 1-click uninstall in **Windows Settings → Apps → Installed apps** (`The Retro Cafeteria POS`) with `deleteAppDataOnUninstall: false` keeping `%APPDATA%\@retro\pos` intact. | Portable has no Windows Apps entry; users manually delete files and risk confusion over where `userData` lives. |
| **CI & Release Footprint** | Single installer + `.blockmap` + `latest.yml`; faster CI/release uploads. | ~2x build time and ~2x release asset size. |

**Decision:** Adopt **Approach A (Setup `.exe` only)** and remove the `portable` target completely.

---

## 3. Approved NSIS & Build Configuration (`apps/pos/package.json`)

### 3.1 Build Targets & Scripts
- **Version:** `"0.1.3"`
- **`scripts.package:win`:** `"electron-vite build && electron-builder --win nsis"`
- **`scripts.release:win`:** `"electron-vite build && electron-builder --win nsis --publish always"`
- **`build.win.target`:** `[{ "target": "nsis", "arch": ["x64"] }]` (remove `{ "target": "portable", "arch": ["x64"] }`)
- **`build.portable`:** Removed entirely.

### 3.2 `build.nsis` Options (Verified Against `electron-builder` v26.18.0)

Verified against [nsisOptions.d.ts](file:///C:/retro/node_modules/app-builder-lib/out/targets/nsis/nsisOptions.d.ts), [CommonWindowsInstallerConfiguration.d.ts](file:///C:/retro/node_modules/app-builder-lib/out/options/CommonWindowsInstallerConfiguration.d.ts), and [NsisTarget.js](file:///C:/retro/node_modules/app-builder-lib/out/targets/nsis/NsisTarget.js):

| Key | Value | Purpose & Type Verification |
| :--- | :--- | :--- |
| `oneClick` | `true` | Creates a 1-click NSIS installer with no wizard steps (`NsisOptions.oneClick`, `nsisOptions.d.ts:78`). |
| `perMachine` | `false` | Installs per-user under `%LOCALAPPDATA%\Programs\` with no administrator/UAC prompt (`NsisOptions.perMachine`, `nsisOptions.d.ts:82,89`; `CommonWindowsInstallerConfiguration.perMachine`, line `8`). |
| `deleteAppDataOnUninstall` | `false` | One-click uninstaller removes application binaries/shortcuts only and **preserves** `%APPDATA%\@retro\pos\` (SQLite DB `retro-pos.sqlite`, bills, GST reports, backups, `retro-receipt-logo.bmp`, and 98 menu photos) (`NsisOptions.deleteAppDataOnUninstall`, `nsisOptions.d.ts:184-187`). |
| `runAfterFinish` | `true` | Automatically launches the POS right after installation completes (`CommonWindowsInstallerConfiguration.runAfterFinish`, line `13`). |
| `createDesktopShortcut` | `true` | Creates a Desktop shortcut (`CommonWindowsInstallerConfiguration.createDesktopShortcut`, line `18`). |
| `createStartMenuShortcut` | `true` | Creates a Start Menu shortcut (`CommonWindowsInstallerConfiguration.createStartMenuShortcut`, line `23`). |
| `shortcutName` | `"The Retro Cafeteria POS"` | Names both Desktop and Start Menu shortcuts (`CommonWindowsInstallerConfiguration.shortcutName`, line `32`). |
| `uninstallDisplayName` | `"The Retro Cafeteria POS"` | Sets a clean, version-independent entry name in **Windows Settings → Apps** (`NsisOptions.uninstallDisplayName`, `nsisOptions.d.ts:145`, overriding default `${productName} ${version}`). |
| `artifactName` | `"The-Retro-Cafeteria-POS-Setup-${version}.${ext}"` | Keeps predictable naming for `latest.yml` and GitHub Release downloads (`NsisOptions.artifactName`, `nsisOptions.d.ts:182`). |
| `allowToChangeInstallationDirectory` | **Removed** | Marked `*assisted installer only*` (`nsisOptions.d.ts:102-105`). `NsisTarget.js:558-560` explicitly throws `InvalidConfigurationError("allowToChangeInstallationDirectory makes sense only for assisted installer (please set oneClick to false)")` if left enabled with `oneClick: true`. |

---

## 4. Compatibility Verification: `updateService.ts` & CI Workflow

### 4.1 `apps/pos/src/main/services/updateService.ts`
Audited [updateService.ts](file:///C:/retro/apps/pos/src/main/services/updateService.ts) (lines 1–209). **No breaking changes are required** for `v0.1.3`:
- **Updater configuration (`lines 67–69`):** `autoDownload = true`, `autoInstallOnAppQuit = true`, and `disableWebInstaller = true` align directly with the single NSIS `latest.yml` + `.blockmap` differential update flow.
- **Portable guard (`lines 45–57`):** `const isPortable = options.isPortable ?? Boolean(process.env.PORTABLE_EXECUTABLE_DIR)` evaluates to `false` on installed Setup builds, enabling `electron-updater` unconditionally for all `v0.1.3+` end-user installs. Keeping the guard is harmless and prevents accidental update checks if someone ever runs an unpackaged binary with `PORTABLE_EXECUTABLE_DIR` set.
- **Install & relaunch (`lines 192–194`):** `updater.quitAndInstall(false, true)` (`isSilent = false`, `isForceRunAfter = true`) displays the brief NSIS update progress bar and automatically restarts the app after updating. Switching to `oneClick: true` + `perMachine: false` makes `quitAndInstall` smoother because updates overwrite the per-user install folder without triggering a UAC prompt.
- **Minor non-breaking note (`line 46`):** `app?.getVersion?.() || '0.1.1'` only falls back to `'0.1.1'` if `app.getVersion()` is unavailable; in packaged Electron builds it reads `'0.1.3'` from `apps/pos/package.json`.

### 4.2 `.github/workflows/release.yml`
Audited [release.yml](file:///C:/retro/.github/workflows/release.yml) (lines 1–53):
- Tag pushes (`v*`) run `npm ci`, typecheck all 4 workspaces (`packages/shared`, `apps/pos`, `apps/mcp`, `apps/relay`), run `npm test`, rebuild `better-sqlite3` for Electron `33.4.11`, create the GitHub Release if missing, and execute `npm --workspace=@retro/pos run release:win`.
- Because `release:win` now runs `electron-vite build && electron-builder --win nsis --publish always`, CI automatically uploads **only** `The-Retro-Cafeteria-POS-Setup-0.1.3.exe`, `The-Retro-Cafeteria-POS-Setup-0.1.3.exe.blockmap`, and `latest.yml`.

---

## 5. Migration Note for Existing `v0.1.2` Per-Machine ("All Users") Installs

In `v0.1.2`, the assisted installer (`oneClick: false`) allowed installing system-wide ("All Users", writing to `Program Files` and `HKLM` uninstall keys). Because `v0.1.3` switches to a per-user 1-click install (`oneClick: true`, `perMachine: false`, writing to `%LOCALAPPDATA%\Programs\` and `HKCU` uninstall keys):

- **One-time migration step:** Clients who previously installed `v0.1.2` per-machine ("All Users") should **uninstall `v0.1.2` once** from **Windows Settings → Apps → Installed apps** before running `The-Retro-Cafeteria-POS-Setup-0.1.3.exe`.
- **Why:** A per-user (`HKCU`) NSIS installer does not elevate to remove a legacy `HKLM` All-Users installation, which would otherwise leave two entries in Windows Apps and stale `Program Files` shortcuts.
- **Data preservation guarantee:** Uninstalling `v0.1.2` (and any future `v0.1.3+` uninstalls) does **not** touch `%APPDATA%\@retro\pos\`; all SQLite orders, GST invoices, credit notes, settings, backups, receipt logo BMP, and 98 product photos remain intact and are picked up automatically by `v0.1.3` on first launch.

---

## 6. Verification Plan

1. **Static & Type Verification:**
   - Confirm `apps/pos/package.json` contains `"version": "0.1.3"`, `win.target` = `nsis` (`x64`) only, no `portable` block, no `allowToChangeInstallationDirectory`, `oneClick: true`, `perMachine: false`, `deleteAppDataOnUninstall: false`, `runAfterFinish: true`, `createDesktopShortcut: true`, `createStartMenuShortcut: true`, `shortcutName: "The Retro Cafeteria POS"`, and `uninstallDisplayName: "The Retro Cafeteria POS"`.
   - Run `npx tsc --noEmit` across `packages/shared`, `apps/pos`, `apps/mcp`, and `apps/relay`.
2. **Test Suites:**
   - Run `npm --workspace=@retro/shared test` and `npm --workspace=@retro/relay test`.
   - Run Vitest for `apps/pos` and `apps/mcp` under Electron Node (`ELECTRON_RUN_AS_NODE=1`) so ABI 130 `better-sqlite3` tests pass without rebuilding native modules.
3. **Packaging Verification (`npm --workspace=@retro/pos run package:win`):**
   - Confirm `electron-builder --win nsis` succeeds with zero `InvalidConfigurationError` warnings.
   - Verify `release/The-Retro-Cafeteria-POS-Setup-0.1.3.exe`, `release/The-Retro-Cafeteria-POS-Setup-0.1.3.exe.blockmap`, and `release/latest.yml` exist, and **no** `Portable-0.1.3.exe` is produced.
   - Inspect `release/latest.yml` to verify `version: 0.1.3` and `path: The-Retro-Cafeteria-POS-Setup-0.1.3.exe`.
4. **GitHub Release & CI Gate:**
   - Tag `v0.1.3` and confirm `.github/workflows/release.yml` passes green and attaches only the 3 expected release assets (`Setup .exe`, `.blockmap`, `latest.yml`).
5. **End-User Smoke Checklist (Windows 10/11):**
   - Run `The-Retro-Cafeteria-POS-Setup-0.1.3.exe` on a clean/standard Windows account → installs in 1 click without UAC prompt, creates Desktop & Start Menu shortcuts, and launches automatically.
   - Uninstall via **Windows Settings → Apps → The Retro Cafeteria POS** → removes app/shortcuts in 1 click while `%APPDATA%\@retro\pos\` remains completely intact.
