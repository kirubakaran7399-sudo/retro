# THE RETRO CAFETERIA — Desktop POS

Offline-first Windows Desktop Point of Sale (POS) built with Electron, React, TypeScript, and SQLite (`WAL` mode) for **THE RETRO CAFETERIA**.

---

## Download & Install (Windows 10 / 11)

Download the latest release from **[GitHub Releases](https://github.com/kirubakaran7399-sudo/retro/releases/latest)**:

1. **One-Click Installer (`v0.1.4.1` — includes Auto-Updates):** Download **`The-Retro-Cafeteria-POS-Setup-0.1.4.1.exe`** (the single Setup `.exe` asset).
   - **1-Click Install:** Double-click to install per-user (no administrator/UAC prompt needed), create Desktop and Start Menu shortcuts, launch automatically after installation, and receive automatic background updates when online.
   - **1-Click Uninstall (Data Safe):** Uninstall anytime in 1 click via **Windows Settings → Apps → Installed apps → The Retro Cafeteria POS**. Uninstalling removes only the application — your local database, bills, GST reports, backups, and product photos in `%APPDATA%\@retro\pos\` remain untouched.

> **Upgrading from `v0.1.2` (All-Users Install):** If you previously installed `v0.1.2` system-wide ("All Users"), uninstall `v0.1.2` once from **Windows Settings → Apps** before running the `v0.1.4.1` Setup `.exe`. Your shop data in `%APPDATA%\@retro\pos\` will be preserved.

> **Windows SmartScreen Note:** Because this open-source build is not commercially code-signed, Windows Defender SmartScreen may show *"Windows protected your PC"* on first launch. Click **More info** → **Run anyway**.

---

## First Launch & Default Login PINs

On first launch, the app automatically creates a local database in `%APPDATA%\@retro\pos\` with the full **16-category / 98-item menu**, **98 item photos**, and the **80mm monochrome receipt logo**.

| Role | Default PIN | Access |
| :--- | :---: | :--- |
| **Cashier** | `0000` | Counter billing, Dine-In tables (`T1`–`T12`), Takeaway, Swiggy/Zomato, KOTs, Order History, Menu Availability |
| **Owner** | `1234` | Everything above + Inventory & Stock Valuation, Daily/Monthly GST & Z-Reports, Settings & Menu Editor, Staff PINs, Backups |

> **IMPORTANT — Change Default PINs First:**
> Immediately open the top-left menu → **Settings & Menu** (enter Owner PIN `1234`) → **Staff PINs**, and change both the **Owner** and **Cashier** PINs before taking live orders. While there, fill in your **Café Name, Address, Phone, GSTIN, and FSSAI License** under the **Café & GST** tab.

---

## 80mm USB Thermal Printer Setup (ATPOS HL-300 / ESC/POS)

- **Driver:** Uses the native **Windows Raw Print Spooler** (`winspool.Drv`). Install the standard Windows printer driver or `Generic / Text Only` USB queue — **do not** replace the driver with WinUSB/Zadig.
- **Queue Name:** Open **Settings & Menu → ATPOS Printer & Status** and enter your exact Windows printer queue name (default: `ATPOS HL-300`).
- **Currency Symbol (`Rs.`):** Keep **Receipt Currency Symbol** set to `Rs.` for standard 80mm thermal printers. Built-in printer code tables (`PC437`–`PC858`) do not include the UTF-8 `₹` character and may print blank or garbled glyphs.
- **Verify Printing:** Click **Test Print Bill + KOT** inside **ATPOS Printer & Status** to verify 48-character Font A alignment, bitmap logo sharpness, and `GS V` auto-cut. Print jobs time out cleanly after 5 seconds without blocking billing if the printer is offline.

---

## Counter Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `F2` | Focus item search |
| `F4` | Hold order / Send KOT |
| `F8` | Confirm order / Open payment checkout |
| `Alt + 1..4` | Switch channel (Dine-In, Takeaway, Swiggy, Zomato) |
| `Arrow Keys` | Navigate menu grid |
| `Esc` | Close active modal |

---

## Automatic Updates (Chrome-Style, Owner-Only)

- **Background Check & Download:** Installed Setup builds (`v0.1.1+`) quietly check GitHub Releases for newer versions 15 seconds after startup and every 6 hours when online (never interrupting offline billing).
- **Owner-Only Control:** Open **Settings & Menu** (Owner PIN) → **Backups → App Updates** to see the current version, run **Check for Updates**, or click **Restart & Install Update** once a download completes. Shop orders, menu, photos, and settings in `%APPDATA%\@retro\pos\` stay untouched across updates.
- **Publishing Future Updates (Developers):** Bump `"version"` in `apps/pos/package.json`, commit to `main`, and push a version tag (e.g. `git tag v0.1.3 && git push origin main v0.1.3`). GitHub Actions automatically tests, builds the Setup `.exe` installer + `latest.yml`, and publishes the Release.

---

## Key Features

- **100% Offline-First:** Local SQLite (`WAL` mode) database with atomic multi-table transactions and automated daily rolling backups (`%APPDATA%\@retro\pos\backups\`).
- **Channels & GST Compliance:**
  - **Dine-In** (`T1`–`T12` table tabs or Pay-First) & **Takeaway**: 5% GST-inclusive billing (`SAC 996331`, 2.5% CGST + 2.5% SGST, ₹1 round-off) with `RC/<FY>/<seq>` invoices.
  - **Swiggy & Zomato**: Section 9(5) aggregator accounting (`AGG/<FY>/<seq>`, 4-digit pickup code, 0 restaurant GST liability).
  - **Void & Credit Notes**: Settled bills are never silently deleted — voiding issues a formal Credit Note (`CN/<FY>/<seq>`).
- **Menu & Image Cropping:** Full CRUD for categories, items, variants, paid add-ons, CSV/JSON import, and built-in product photo cropping.
- **Reports & Exports:** Daily/Monthly GST summaries (Gross Invoiced minus Credit Notes), 80mm Daily Z-Report printout, and formula-safe CSV export.

---

## Developer Guide

### Repository Structure

- `packages/shared` — Shared TypeScript domain types and integer-paise GST / business-day (`04:00 AM` cutoff) / FY math
- `apps/pos` — Electron + React 18 + Tailwind v4 + `better-sqlite3` Desktop POS
- `apps/mcp` — Local MCP stdio server for POS inspection & operations
- `apps/relay` — WhatsApp Cloud API PDF receipt relay service

### Prerequisites

- **Node.js 20+** and **npm**
- **Windows 10/11** (for `electron-builder` NSIS builds and Windows Raw Print Spooler)
- Build tools for native `better-sqlite3` if rebuilding from source

### Commands

```powershell
# Install dependencies (from repo root)
npm install

# Typecheck all packages
npx tsc -p packages/shared/tsconfig.json --noEmit
npx tsc -p apps/pos/tsconfig.json --noEmit
npx tsc -p apps/mcp/tsconfig.json --noEmit
npx tsc -p apps/relay/tsconfig.json --noEmit

# Build POS bundle (outputs to apps/pos/out/)
npm --workspace=@retro/pos run build

# Run POS in dev mode (ensure better-sqlite3 matches Electron ABI first)
npx --yes @electron/rebuild -f -w better-sqlite3 -v 33.4.11
npm --workspace=@retro/pos run dev

# Build Windows Setup (.exe) into release/
npm --workspace=@retro/pos run package:win
```

### Running Tests

When running Vitest from Windows with Electron's ABI (`better_sqlite3.node` compiled for Electron v33):

```powershell
# Shared & Relay suites (pure JS/TS)
npm --workspace=@retro/shared test
npm --workspace=@retro/relay test

# POS & MCP suites using Electron's Node runtime (matching ABI 130)
$env:ELECTRON_RUN_AS_NODE = "1"
.\node_modules\electron\dist\electron.exe .\node_modules\vitest\vitest.mjs run --root apps\pos
.\node_modules\electron\dist\electron.exe .\node_modules\vitest\vitest.mjs run --root apps\mcp
Remove-Item Env:ELECTRON_RUN_AS_NODE
```
