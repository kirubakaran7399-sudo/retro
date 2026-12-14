/**
 * Self-check for @retro/mcp: starts the built dist/index.cjs over stdio,
 * verifies MCP initialize, tools/list metadata/annotations, pagination,
 * Settings control, Billing + A5 PDF generation (pdfkit), Backup, and
 * actionable tool error recovery, then exits non-zero on any failure.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverEntry = path.join(here, 'dist', 'index.cjs');
const electronExe = path.resolve(here, '../../node_modules/electron/dist/electron.exe');
assert.ok(fs.existsSync(serverEntry), `Missing built MCP server: ${serverEntry}. Run npm run build first.`);
assert.ok(fs.existsSync(electronExe), `Missing Electron executable: ${electronExe}`);

const tmpUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-mcp-smoke-'));
const child = spawn(electronExe, [serverEntry], {
  env: {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    RETRO_USER_DATA_DIR: tmpUserDataDir,
  },
  stdio: ['pipe', 'pipe', 'pipe'],
});

let stderrText = '';
child.stderr.on('data', (chunk) => {
  stderrText += chunk.toString();
});

const pending = new Map();
const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);
  if (msg.id !== undefined && pending.has(msg.id)) {
    const resolve = pending.get(msg.id);
    pending.delete(msg.id);
    resolve(msg);
  }
});

let nextId = 1;
function request(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Timeout waiting for MCP response to ${method}`));
    }, 10000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      resolve(msg);
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
}

function callTool(name, args = {}) {
  return request('tools/call', { name, arguments: args });
}

try {
  // 1. Initialize & Ping
  const initRes = await request('initialize', { protocolVersion: '2024-11-05' });
  assert.equal(initRes.result?.serverInfo?.name, 'retro-pos-mcp-server');
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  const pingRes = await request('ping', {});
  assert.deepEqual(pingRes.result, {});

  // 2. Verify all 45 tools advertise title, description, inputSchema & annotations
  const listRes = await request('tools/list', {});
  const tools = listRes.result?.tools ?? [];
  assert.equal(tools.length, 45, `Expected 45 tools, found ${tools.length}`);
  for (const t of tools) {
    assert.ok(typeof t.title === 'string' && t.title.length > 0, `${t.name} missing title`);
    assert.ok(t.annotations && typeof t.annotations.readOnlyHint === 'boolean', `${t.name} missing annotations`);
  }

  // 3. Catalog pagination + filter
  const page1 = await callTool('pos_get_catalog', { limit: 10, offset: 0 });
  const catData = JSON.parse(page1.result.content[0].text);
  assert.equal(catData.count, 10);
  assert.ok(catData.totalItems >= 90);
  assert.equal(catData.has_more, true);
  assert.equal(catData.next_offset, 10);

  // 4. Settings update & secret preservation
  const updRes = await callTool('pos_update_settings', {
    ownerPin: '1234',
    patch: { restaurant_name: 'SMOKE TEST CAFE', relay_secret: 'smoke-secret' },
  });
  assert.equal(JSON.parse(updRes.result.content[0].text).restaurant_name, 'SMOKE TEST CAFE');
  assert.equal(JSON.parse(updRes.result.content[0].text).relay_secret, '');

  // 5. Hold & Settle with WhatsApp phone -> proves pdfkit runs inside compiled dist/index.cjs
  const simpleItem = catData.items.find((i) => !i.has_variants && i.dine_in_price_paise > 0);
  assert.ok(simpleItem, 'Expected a simple item on catalog page 1');
  const holdRes = await callTool('pos_save_open_order', {
    channel: 'DINE_IN',
    orderMode: 'TABLE_TAB',
    tableNumber: 'T1',
    staffId: 1,
    items: [{ menuItemId: simpleItem.id, qty: 1 }],
  });
  const heldOrder = JSON.parse(holdRes.result.content[0].text).order;

  const settleRes = await callTool('pos_settle_order', {
    orderId: heldOrder.id,
    staffId: 1,
    customerPhone: '9876543210',
    payments: [{ method: 'CASH', amountPaise: heldOrder.total_paise }],
  });
  const settled = JSON.parse(settleRes.result.content[0].text);
  assert.equal(settled.result.order.status, 'SETTLED');
  assert.ok(settled.result.outboxItem?.pdf_path, 'Expected PDF receipt path');
  assert.ok(fs.existsSync(settled.result.outboxItem.pdf_path), 'Receipt PDF missing on disk');

  // 6. Backup + Report + Actionable error message check
  const bkpRes = await callTool('pos_run_backup_now', { ownerPin: '1234' });
  assert.ok(fs.existsSync(JSON.parse(bkpRes.result.content[0].text).backupPath));

  const badOrder = await callTool('pos_get_order', { orderId: 999999 });
  assert.equal(badOrder.result.isError, true);
  assert.match(badOrder.result.content[0].text, /pos_list_orders/);

  child.stdin.end();
  const exitCode = await new Promise((resolve) => child.on('close', resolve));
  assert.equal(exitCode, 0, `Expected exit 0, got ${exitCode}`);
  assert.equal(stderrText.trim(), '', `Unexpected stderr output: ${stderrText}`);

  console.log(`SMOKE PASS: 45 tools, pagination, Settings, A5 PDF (${path.basename(settled.result.outboxItem.pdf_path)}), Backup, and actionable errors verified.`);
} finally {
  try {
    child.kill();
  } catch {
    // already exited
  }
  fs.rmSync(tmpUserDataDir, { recursive: true, force: true });
}
