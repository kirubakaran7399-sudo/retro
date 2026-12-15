# Design: Brand Logo Integration, Receipt Currency Fix, & D:\retro Workspace Repair

**Date:** 2026-12-15
**Status:** Approved via `/grill-me` session

## Scope
1. **Brand Logo Integration (`D:\retro\asset\IMG_20261211_080102.png`):**
   - Extract the red rounded-diamond `R`-cup + steam mark onto a **transparent RGBA PNG** (`apps/pos/src/renderer/assets/retro-logo.png`, `256×256`) and a main-process/window icon (`apps/pos/src/main/retro-icon.png`, `256×256`, copied into `out/main/` by `electron.vite.config.ts`).
   - Display `retro-logo.png` cleanly on:
     - **Login Screen** ([PinLock.tsx](file:///D:/retro/apps/pos/src/renderer/components/PinLock.tsx)) replacing the generic `<Lock />` box.
     - **Top Header & Nav Drawer** ([App.tsx](file:///D:/retro/apps/pos/src/renderer/App.tsx)) beside `THE RETRO CAFETERIA`.
     - **Electron Desktop Window / Taskbar** ([main/index.ts](file:///D:/retro/apps/pos/src/main/index.ts)) via `BrowserWindow({ icon })`.
   - Generate an uncompressed **1-bit monochrome BMP** (crisp black-on-white thermal line art, `256×256`, `<= 576px` wide) saved persistently to `%APPDATA%\@retro\pos\retro-receipt-logo.bmp` and configured in live POS `settings.logo_path` for `GS v 0` receipt printing.

2. **80mm Thermal Printer Currency Symbol Fix (`ATPOS HL-300` on `USB001`):**
   - Per `80mm Program Manual.pdf`, the printer's code tables (`PC437`–`PC858`) do not include UTF-8 `₹`.
   - Switch live POS `settings.currency_symbol` from `₹` to `Rs.` via `pos_update_settings` while keeping the verified `Generic / Text Only` spooler queue (`ATPOS HL-300` on `USB001`).

3. **`D:\retro` VS Code TypeScript & Local Ignore Cleanup:**
   - Reinstall full `devDependencies` (`@types/node`, `typescript`, `electron-vite`, etc.) in `D:\retro` so `tsc --noEmit` and VS Code clear `Cannot find type definition file for 'node'` across `apps/pos` and `apps/mcp`.
   - Exclude local IDE/agent folders (`.mcp.json`, `.vscode/`, `.claude/`, `.agents/skills/`) via `.git/info/exclude` without mutating tracked `.gitignore`.
