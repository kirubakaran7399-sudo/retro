# `@retro/mcp` (`retro-pos-mcp-server`) — The Retro Cafeteria POS MCP Server

Standalone **Model Context Protocol (MCP)** `stdio` server exposing **45 annotated tools** covering all counter billing, tables, GST checkout, kitchen tickets, inventory/stock valuation, Daily/Monthly GST reports, thermal printing, WhatsApp receipt outbox, and **every control in the 5-tab Settings page**.

## Build, Smoke Check & Run

```powershell
# From repo root (C:\retro)
npm --workspace=@retro/mcp run build
npm --workspace=@retro/mcp run smoke
npm --workspace=@retro/mcp test

# Run over stdio using Electron's Node ABI (matches compiled better-sqlite3)
$env:ELECTRON_RUN_AS_NODE="1"
C:\retro\node_modules\electron\dist\electron.exe C:\retro\apps\mcp\dist\index.cjs
```

## Example `mcp_config.json` Registration

```json
{
  "mcpServers": {
    "retro-pos": {
      "command": "C:\\retro\\node_modules\\electron\\dist\\electron.exe",
      "args": ["C:\\retro\\apps\\mcp\\dist\\index.cjs"],
      "env": {
        "ELECTRON_RUN_AS_NODE": "1"
      }
    }
  }
}
```

## Safety & Printing Rules

- **Shared Live SQLite WAL Database:** Reads/writes `%APPDATA%\@retro\pos\retro-pos.sqlite` by default (override via `RETRO_USER_DATA_DIR` or `RETRO_DB_PATH`). Works both while the POS app is closed and concurrently when open.
- **Owner PIN Enforcement:** Sensitive Settings, Reports, Inventory Stock, Cancel KOT, Void Credit Note, Backup, and Launch Day Reset tools require your valid Owner PIN (`1234` default).
- **Launch Day Reset Double-Guard:** `pos_reset_launch_day` requires both valid `ownerPin` and `confirm: "CONFIRM_RESET"`.
- **No Unwanted Paper Waste:** Order and print tools save to SQLite without sending physical paper (`print: false` default) and return readable receipt previews unless `print: true` is explicitly passed.
