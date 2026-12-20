import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../../pos/src/main/db/connection';
import { seedDefaultsIfEmpty } from '../../../pos/src/main/db/seed';
import { LogoRasterCache } from '../../../pos/src/main/printing/escposFormatter';
import { PrintQueue, VirtualPreviewTransport } from '../../../pos/src/main/printing/windowsSpooler';
import { createPosTools } from '../posTools';
import { RetroMcpServer } from '../stdioServer';

const tempDirs: string[] = [];

function createTestServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-mcp-test-'));
  tempDirs.push(tmpDir);

  const dbPath = path.join(tmpDir, 'retro-pos.sqlite');
  const defaultBackupDir = path.join(tmpDir, 'backups');
  const receiptsDir = path.join(tmpDir, 'receipts');
  const menuPhotosDir = path.join(tmpDir, 'menu-photos');
  const printPreviewDir = path.join(tmpDir, 'virtual-print');

  const db = openDatabase(dbPath);
  seedDefaultsIfEmpty(db);

  const transport = new VirtualPreviewTransport(printPreviewDir);
  const tools = createPosTools({
    db,
    userDataDir: tmpDir,
    defaultBackupDir,
    receiptsDir,
    menuPhotosDir,
    exportsDir: path.join(tmpDir, 'exports'),
    logoCache: new LogoRasterCache(),
    printQueue: new PrintQueue(transport),
    virtualPreview: true,
  });

  const server = new RetroMcpServer(
    { name: 'retro-pos-mcp-server', version: '0.1.0' },
    tools,
  );

  return { server, db, transport, printPreviewDir, tmpDir };
}

async function callTool(
  server: RetroMcpServer,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ isError?: boolean; data: any; rawText: string }> {
  const replyRaw = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  );
  const parsed = JSON.parse(replyRaw!);
  expect(parsed.error).toBeUndefined();
  const rawText = parsed.result.content[0].text as string;
  let data: unknown = rawText;
  try {
    data = JSON.parse(rawText);
  } catch {
    // plain error string when isError is true
  }
  return { isError: parsed.result.isError, data, rawText };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('@retro/mcp POS server', () => {
  it('handles JSON-RPC initialize, ping, tools/list, and unknown tool/method errors', async () => {
    const { server, db } = createTestServer();
    try {
      const initReply = JSON.parse(
        (await server.handleMessage(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: { protocolVersion: '2024-11-05' },
          }),
        ))!,
      );
      expect(initReply.result.protocolVersion).toBe('2024-11-05');
      expect(initReply.result.serverInfo.name).toBe('retro-pos-mcp-server');

      const pingReply = JSON.parse(
        (await server.handleMessage(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' })))!,
      );
      expect(pingReply.result).toEqual({});

      const notif = await server.handleMessage(
        JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      );
      expect(notif).toBeNull();

      const listReply = JSON.parse(
        (await server.handleMessage(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' })))!,
      );
      const listedTools = listReply.result.tools as Array<{
        name: string;
        title?: string;
        annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
      }>;
      const toolNames = listedTools.map((t) => t.name);
      expect(toolNames.length).toBe(45);
      for (const tool of listedTools) {
        expect(typeof tool.title).toBe('string');
        expect(typeof tool.annotations?.readOnlyHint).toBe('boolean');
        expect(typeof tool.annotations?.destructiveHint).toBe('boolean');
      }
      expect(toolNames).toContain('pos_update_settings');
      expect(toolNames).toContain('pos_reset_launch_day');
      expect(toolNames).toContain('pos_settle_order');
      expect(toolNames).toContain('pos_upload_menu_photo');

      const missingOrder = await callTool(server, 'pos_get_order', { orderId: 999999 });
      expect(missingOrder.isError).toBe(true);
      expect(missingOrder.rawText).toContain('pos_list_orders');

      const unknownTool = JSON.parse(
        (await server.handleMessage(
          JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'nope' } }),
        ))!,
      );
      expect(unknownTool.error.code).toBe(-32602);
    } finally {
      db.close();
    }
  });

  it('controls the entire Settings page (Cafe/GST, Printer, Backups, WhatsApp, Staff PINs, Menu CRUD, Photos, Importers, Launch Reset)', async () => {
    const { server, db, printPreviewDir } = createTestServer();
    try {
      // Tab 1, 3, 4: Settings & secret masking
      const pubBefore = await callTool(server, 'pos_get_settings');
      expect(pubBefore.data.restaurant_name).toBe('THE RETRO CAFETERIA');
      expect(pubBefore.data.relay_secret).toBe('');

      const unauthOwnerSettings = await callTool(server, 'pos_get_owner_settings', { ownerPin: '0000' });
      expect(unauthOwnerSettings.isError).toBe(true);
      expect(unauthOwnerSettings.rawText).toContain('INVALID_OWNER_PIN');

      const updatedSettings = await callTool(server, 'pos_update_settings', {
        ownerPin: '1234',
        patch: {
          restaurant_name: 'RETRO ROASTERS',
          gstin: '29ABCDE1234F1Z5',
          printer_name: 'ATPOS HL-300',
          backup_retention_days: '14',
          relay_url: 'https://relay.example.com',
          relay_secret: 'super-secret-token',
        },
      });
      expect(updatedSettings.data.restaurant_name).toBe('RETRO ROASTERS');
      expect(updatedSettings.data.relay_secret).toBe('');

      const ownerSettings = await callTool(server, 'pos_get_owner_settings', { ownerPin: '1234' });
      expect(ownerSettings.data.relay_secret).toBe('');
      expect(ownerSettings.data.relay_secret_configured).toBe(true);
      expect(ownerSettings.data.backup_retention_days).toBe(14);

      // Tab 3: Printer status & Test print (default no-print preview vs print=true)
      const printerStatus = await callTool(server, 'pos_get_printer_status');
      expect(printerStatus.data.status).toBe('VIRTUAL_PREVIEW');

      const testPreview = await callTool(server, 'pos_test_print');
      expect(testPreview.data.outcomes).toHaveLength(2);
      expect(testPreview.data.outcomes[0].printed).toBe(false);
      expect(testPreview.data.outcomes[0].previewText).toContain('RETRO ROASTERS');
      expect(fs.existsSync(printPreviewDir)).toBe(false);

      const testPhysical = await callTool(server, 'pos_test_print', { print: true });
      expect(testPhysical.data.outcomes[0].printed).toBe(true);
      expect(fs.readdirSync(printPreviewDir).filter((f) => f.endsWith('.bin'))).toHaveLength(2);

      // Tab 4: Backups
      const backupRes = await callTool(server, 'pos_run_backup_now', { ownerPin: '1234' });
      expect(fs.existsSync(backupRes.data.backupPath)).toBe(true);
      const backupStatus = await callTool(server, 'pos_get_backup_status', { ownerPin: '1234' });
      expect(backupStatus.data.count).toBe(1);

      // Tab 5: Staff list + PIN change
      const staffList = await callTool(server, 'pos_list_staff', { ownerPin: '1234' });
      const cashier = (staffList.data.staff as Array<{ id: number; role: string }>).find(
        (s) => s.role === 'CASHIER',
      )!;
      expect(cashier).toBeDefined();
      await callTool(server, 'pos_update_staff_pin', {
        targetStaffId: cashier.id,
        newPin: '2468',
        ownerPin: '1234',
      });
      const verifiedNewCashier = await callTool(server, 'pos_verify_pin', { pin: '2468' });
      expect(verifiedNewCashier.data.role).toBe('CASHIER');

      // Tab 2: Category, Item, Variant, Addon CRUD, Availability, Photo crop upload/read/remove, CSV/JSON import
      const catRes = await callTool(server, 'pos_upsert_category', {
        name: 'Specialty Brews',
        ownerPin: '1234',
      });
      const itemRes = await callTool(server, 'pos_upsert_menu_item', {
        categoryId: catRes.data.id,
        name: 'V60 Pour Over',
        dineInPricePaise: 18000,
        isVeg: true,
        ownerPin: '1234',
      });
      const variantRes = await callTool(server, 'pos_upsert_menu_variant', {
        menuItemId: itemRes.data.id,
        name: 'Large',
        dineInPricePaise: 22000,
        ownerPin: '1234',
      });
      expect(variantRes.data.name).toBe('Large');
      const addonRes = await callTool(server, 'pos_upsert_addon', {
        name: 'Oat Milk',
        pricePaise: 4000,
        isGlobal: true,
        ownerPin: '1234',
      });
      expect(addonRes.data.name).toBe('Oat Milk');

      const availRes = await callTool(server, 'pos_toggle_menu_availability', {
        menuItemId: itemRes.data.id,
        isAvailable: false,
        staffId: cashier.id,
      });
      expect(availRes.data.isAvailable).toBe(false);

      const photoRes = await callTool(server, 'pos_upload_menu_photo', {
        menuItemId: itemRes.data.id,
        sourcePathOrDataUrl:
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        ownerPin: '1234',
      });
      expect(photoRes.data.photo_path).toMatch(/^retro-media:\/\/menu-photos\//);
      const photoData = await callTool(server, 'pos_get_menu_photo', {
        photoPath: photoRes.data.photo_path,
      });
      expect(photoData.data.dataUrl).toMatch(/^data:image\/png;base64,/);
      const removedPhoto = await callTool(server, 'pos_remove_menu_photo', {
        menuItemId: itemRes.data.id,
        ownerPin: '1234',
      });
      expect(removedPhoto.data.photo_path).toBeNull();

      const importCsv = await callTool(server, 'pos_import_menu_csv', {
        csvText: 'category,name,dine_in_price_paise,is_veg\nSpecialty Brews,Chemex,21000,1\n',
        ownerPin: '1234',
      });
      expect(importCsv.isError).toBeUndefined();
      expect(importCsv.data.itemsCount).toBe(1);

      const importJson = await callTool(server, 'pos_import_menu_json', {
        payload: {
          items: [{ category: 'Specialty Brews', name: 'AeroPress', dineInPricePaise: 19000 }],
        },
        ownerPin: '1234',
      });
      expect(importJson.data.itemsCount).toBe(1);
    } finally {
      db.close();
    }
  });

  it('executes full billing, tables, checkout, inventory, GST reports, WhatsApp outbox, void & launch-reset flows', async () => {
    const { server, db, printPreviewDir } = createTestServer();
    try {
      const catalogPage = await callTool(server, 'pos_get_catalog', { limit: 20, offset: 0 });
      expect(catalogPage.data.count).toBe(20);
      expect(catalogPage.data.has_more).toBe(true);
      expect(catalogPage.data.next_offset).toBe(20);
      const catalog = await callTool(server, 'pos_get_catalog', { limit: 200 });
      const simpleItem = (catalog.data.items as Array<{ id: number; has_variants: boolean; dine_in_price_paise: number }>).find(
        (i) => !i.has_variants && i.dine_in_price_paise > 0,
      )!;

      // Save open Dine-In table order on T1 without wasting paper
      const held = await callTool(server, 'pos_save_open_order', {
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T1',
        staffId: 1,
        items: [{ menuItemId: simpleItem.id, qty: 2 }],
      });
      expect(held.data.order.table_number).toBe('T1');
      expect(held.data.printResults[0].printed).toBe(false);
      expect(fs.existsSync(printPreviewDir)).toBe(false);

      // Proforma preview & Move T1 -> T2
      const proforma = await callTool(server, 'pos_print_proforma', { orderId: held.data.order.id });
      expect(proforma.data.printed).toBe(false);
      expect(proforma.data.previewText).toContain('T1');

      const moved = await callTool(server, 'pos_move_or_merge_table', {
        fromOrderId: held.data.order.id,
        targetTableNumber: 'T2',
        staffId: 1,
      });
      expect(moved.data.table_number).toBe('T2');

      // Settle T2 with Customer Phone (generates A5 PDF + whatsapp_outbox)
      const settled = await callTool(server, 'pos_settle_order', {
        orderId: held.data.order.id,
        staffId: 1,
        customerPhone: '9876543210',
        customerName: 'Asha',
        payments: [{ method: 'CASH', amountPaise: held.data.order.total_paise }],
      });
      expect(settled.data.result.order.status).toBe('SETTLED');
      expect(settled.data.result.outboxItem).toBeTruthy();
      expect(fs.existsSync(settled.data.result.outboxItem.pdf_path)).toBe(true);

      const outboxList = await callTool(server, 'pos_list_whatsapp_outbox', { ownerPin: '1234' });
      expect(outboxList.data.items).toHaveLength(1);
      const retryWa = await callTool(server, 'pos_retry_whatsapp', {
        outboxId: outboxList.data.items[0].id,
        ownerPin: '1234',
      });
      expect(retryWa.data.item.status).toBe('PENDING');

      // Daily report & CSV export
      const businessDate = settled.data.result.order.business_date as string;
      const dailyReport = await callTool(server, 'pos_get_daily_report', {
        businessDate,
        ownerPin: '1234',
      });
      expect(dailyReport.data.directOrderCount).toBe(1);
      const csvRes = await callTool(server, 'pos_export_report_csv', {
        periodType: 'DAILY',
        periodValue: businessDate,
        ownerPin: '1234',
      });
      expect(csvRes.data.csv).toContain('Direct Invoiced Orders,1');

      // Stock CRUD & movement
      const stockItem = await callTool(server, 'pos_upsert_inventory_item', {
        name: 'Arabica Beans',
        unit: 'kg',
        currentQty: 5,
        unitCostPaise: 85000,
        lowStockThreshold: 2,
        trackingMode: 'MANUAL',
        ownerPin: '1234',
      });
      const movedStock = await callTool(server, 'pos_record_stock_movement', {
        inventoryItemId: stockItem.data.id,
        movementType: 'PURCHASE',
        qty: 3,
        ownerPin: '1234',
      });
      expect(movedStock.data.item.current_qty).toBe(8);

      // Void order + Credit Note
      const voidRes = await callTool(server, 'pos_void_order', {
        orderId: held.data.order.id,
        reason: 'MCP test void',
        restoreStock: false,
        ownerPin: '1234',
      });
      expect(voidRes.data.creditNote.credit_note_number).toMatch(/^CN\//);

      // Launch Day Reset requires exact confirmation word
      const rejectedReset = await callTool(server, 'pos_reset_launch_day', {
        ownerPin: '1234',
        confirm: 'reset',
      });
      expect(rejectedReset.isError).toBe(true);
      const okReset = await callTool(server, 'pos_reset_launch_day', {
        ownerPin: '1234',
        confirm: 'CONFIRM_RESET',
      });
      expect(okReset.data.reset).toBe(true);
      const ordersAfterReset = await callTool(server, 'pos_list_orders', {});
      expect(ordersAfterReset.data.orders).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it('enforces 2025-06-18 negotiation, truncation safety, strict schemas, setting key validation, and recovery hints', async () => {
    const { server, db } = createTestServer();
    try {
      const initReply = JSON.parse(
        (await server.handleMessage(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 10,
            method: 'initialize',
            params: { protocolVersion: '2025-06-18' },
          }),
        ))!,
      );
      expect(initReply.result.protocolVersion).toBe('2025-06-18');

      // Truncated responses must not leak untruncated structuredContent
      const bigServer = new RetroMcpServer(
        { name: 'retro-pos-mcp-server', version: '0.1.0' },
        [
          {
            name: 'big_tool',
            title: 'Big Tool',
            description: 'Returns oversized payload',
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            inputSchema: { type: 'object', properties: {} },
            handler: () => ({ blob: 'a'.repeat(130_000) }),
          },
        ],
      );
      const bigReply = JSON.parse(
        (await bigServer.handleMessage(
          JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'big_tool', arguments: {} } }),
        ))!,
      );
      expect(bigReply.result.content[0].text).toContain('[Truncated at');
      expect(bigReply.result.structuredContent).toBeUndefined();

      // Schema accuracy for open orders and menu item fields
      const listReply = JSON.parse(
        (await server.handleMessage(JSON.stringify({ jsonrpc: '2.0', id: 12, method: 'tools/list' })))!,
      );
      const byName = new Map(
        (listReply.result.tools as Array<{ name: string; inputSchema: { properties: Record<string, any> } }>).map(
          (t) => [t.name, t.inputSchema.properties],
        ),
      );
      expect(byName.get('pos_save_open_order')?.channel.enum).toEqual(['DINE_IN', 'TAKEAWAY']);
      expect(byName.get('pos_save_open_order')?.orderMode.enum).toEqual(['COUNTER_PAY', 'TABLE_TAB']);
      expect(byName.get('pos_upsert_menu_item')?.hasVariants).toBeUndefined();
      expect(byName.get('pos_upsert_menu_item')?.sortOrder).toBeUndefined();

      // Unknown setting key must fail cleanly rather than silently succeeding
      const badSetting = await callTool(server, 'pos_update_settings', {
        ownerPin: '1234',
        patch: { bogus_setting_key: 'xyz' },
      });
      expect(badSetting.isError).toBe(true);
      expect(badSetting.rawText).toContain('INVALID_SETTING_KEY');

      // Open order reprint must include actionable guidance
      const catalog = await callTool(server, 'pos_get_catalog', {});
      const openOrder = await callTool(server, 'pos_save_open_order', {
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T2',
        staffId: 1,
        items: [{ menuItemId: catalog.data.items[0].id, qty: 1 }],
      });
      const badReprint = await callTool(server, 'pos_reprint_bill', { orderId: openOrder.data.order.id });
      expect(badReprint.isError).toBe(true);
      expect(badReprint.rawText).toContain('pos_print_proforma');
    } finally {
      db.close();
    }
  });

  it('supports Swiggy/Zomato settlement schema, suppresses notification replies, rejects malformed JSON-RPC/args, and validates periodType', async () => {
    const { server, db } = createTestServer();
    try {
      // 1. JSON-RPC notification (no id) must return null even for ping/tools/list
      expect(await server.handleMessage(JSON.stringify({ jsonrpc: '2.0', method: 'ping' }))).toBeNull();
      expect(await server.handleMessage(JSON.stringify({ jsonrpc: '2.0', method: 'tools/list' }))).toBeNull();

      // Non-object / batch payload -> -32600; non-object tool arguments -> -32602
      const batchReply = JSON.parse((await server.handleMessage('[]'))!);
      expect(batchReply.error.code).toBe(-32600);
      const badArgs = JSON.parse(
        (await server.handleMessage(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 21,
            method: 'tools/call',
            params: { name: 'pos_get_catalog', arguments: [1, 2, 3] },
          }),
        ))!,
      );
      expect(badArgs.error.code).toBe(-32602);

      // 2. pos_settle_order schema must include SWIGGY, ZOMATO, AGGREGATOR and work end-to-end
      const listReply = JSON.parse(
        (await server.handleMessage(JSON.stringify({ jsonrpc: '2.0', id: 22, method: 'tools/list' })))!,
      );
      const settleSchema = (
        listReply.result.tools as Array<{ name: string; inputSchema: { properties: Record<string, any> } }>
      ).find((t) => t.name === 'pos_settle_order')!.inputSchema;
      expect(settleSchema.properties.channel.enum).toEqual(['DINE_IN', 'TAKEAWAY', 'SWIGGY', 'ZOMATO']);
      expect(settleSchema.properties.orderMode.enum).toEqual(['COUNTER_PAY', 'TABLE_TAB', 'AGGREGATOR']);

      const catalog = await callTool(server, 'pos_get_catalog', { limit: 50 });
      const item = (catalog.data.items as Array<{ id: number; has_variants: boolean; swiggy_price_paise: number }>).find(
        (i) => !i.has_variants && i.swiggy_price_paise > 0,
      )!;
      const swiggyOrder = await callTool(server, 'pos_settle_order', {
        channel: 'SWIGGY',
        externalAggregatorId: '4321',
        staffId: 1,
        items: [{ menuItemId: item.id, qty: 1 }],
      });
      expect(swiggyOrder.isError).toBeUndefined();
      expect(swiggyOrder.data.result.order.gst_liability).toBe('AGGREGATOR_SEC_9_5');
      expect(swiggyOrder.data.result.order.invoice_number).toMatch(/^AGG\//);

      // 3. Nested array/type validation & periodType validation
      const badItems = await callTool(server, 'pos_save_open_order', {
        channel: 'DINE_IN',
        staffId: 1,
        items: 'not-an-array',
      });
      expect(badItems.isError).toBe(true);
      expect(badItems.rawText).toContain('INVALID_ARGUMENT');

      const badTable = await callTool(server, 'pos_save_open_order', {
        channel: 'DINE_IN',
        tableNumber: 1,
        staffId: 1,
        items: [{ menuItemId: item.id, qty: 1 }],
      });
      expect(badTable.isError).toBe(true);
      expect(badTable.rawText).toContain('INVALID_ARGUMENT');

      const badPeriod = await callTool(server, 'pos_export_report_csv', {
        periodType: 'WEEKLY',
        periodValue: '2026-12-14',
        ownerPin: '1234',
      });
      expect(badPeriod.isError).toBe(true);
      expect(badPeriod.rawText).toContain('INVALID_ARGUMENT');
    } finally {
      db.close();
    }
  });

  it('enforces path confinement, SSRF/PIN/outbox/print auth, PIN lockout, protocol structuredContent gating, and concurrent WAL writes', async () => {
    const { server, db, tmpDir } = createTestServer();
    try {
      // 1. structuredContent omitted for 2024-11-05, included for 2025-06-18
      await server.handleMessage(
        JSON.stringify({ jsonrpc: '2.0', id: 30, method: 'initialize', params: { protocolVersion: '2024-11-05' } }),
      );
      const v24 = JSON.parse(
        (await server.handleMessage(
          JSON.stringify({ jsonrpc: '2.0', id: 31, method: 'tools/call', params: { name: 'pos_get_settings', arguments: {} } }),
        ))!,
      );
      expect(v24.result.structuredContent).toBeUndefined();

      await server.handleMessage(
        JSON.stringify({ jsonrpc: '2.0', id: 32, method: 'initialize', params: { protocolVersion: '2025-06-18' } }),
      );
      const v25 = JSON.parse(
        (await server.handleMessage(
          JSON.stringify({ jsonrpc: '2.0', id: 33, method: 'tools/call', params: { name: 'pos_get_settings', arguments: {} } }),
        ))!,
      );
      expect(v25.result.structuredContent).toBeDefined();

      // 2. Path confinement on CSV export, Backup override, and Settings paths
      const evilCsv = await callTool(server, 'pos_export_report_csv', {
        periodType: 'DAILY',
        periodValue: '2026-12-14',
        outputPath: path.join(os.tmpdir(), 'outside-retro-export.csv'),
        ownerPin: '1234',
      });
      expect(evilCsv.isError).toBe(true);
      expect(evilCsv.rawText).toContain('INVALID_PATH');

      const safeCsv = await callTool(server, 'pos_export_report_csv', {
        periodType: 'DAILY',
        periodValue: '2026-12-14',
        outputPath: 'daily-check.csv',
        ownerPin: '1234',
      });
      expect(safeCsv.isError).toBeUndefined();
      expect(safeCsv.data.savedPath).toBe(path.join(tmpDir, 'exports', 'daily-check.csv'));
      expect(fs.existsSync(safeCsv.data.savedPath)).toBe(true);

      const evilBackup = await callTool(server, 'pos_run_backup_now', {
        ownerPin: '1234',
        backupDir: path.join(os.tmpdir(), 'outside-retro-backup'),
      });
      expect(evilBackup.isError).toBe(true);
      expect(evilBackup.rawText).toContain('INVALID_PATH');

      // 3. Reject non-HTTPS relay_url (except localhost) and local file path photo upload
      const badRelay = await callTool(server, 'pos_update_settings', {
        ownerPin: '1234',
        patch: { relay_url: 'http://evil.example.com/webhook' },
      });
      expect(badRelay.isError).toBe(true);
      expect(badRelay.rawText).toContain('INVALID_RELAY_URL');

      const cat = await callTool(server, 'pos_get_catalog', { limit: 10 });
      const firstItemId = cat.data.items[0].id as number;
      const localPhotoAttempt = await callTool(server, 'pos_upload_menu_photo', {
        menuItemId: firstItemId,
        sourcePathOrDataUrl: path.join(tmpDir, 'retro-pos.sqlite'),
        ownerPin: '1234',
      });
      expect(localPhotoAttempt.isError).toBe(true);
      expect(localPhotoAttempt.rawText).toContain('INVALID_ARGUMENT');

      // 4. pos_retry_whatsapp & pos_retry_print require Owner PIN; invalid status rejected in pos_list_orders
      const unauthWa = await callTool(server, 'pos_retry_whatsapp', { outboxId: 1 });
      expect(unauthWa.isError).toBe(true);
      expect(unauthWa.rawText).toContain('INVALID_OWNER_PIN');

      const unauthPrint = await callTool(server, 'pos_retry_print', { rawBase64: 'QQ==', label: 'test' });
      expect(unauthPrint.isError).toBe(true);
      expect(unauthPrint.rawText).toContain('INVALID_OWNER_PIN');

      const badOrderStatus = await callTool(server, 'pos_list_orders', { status: 'BOGUS' });
      expect(badOrderStatus.isError).toBe(true);
      expect(badOrderStatus.rawText).toContain('INVALID_ARGUMENT');

      // 5. Concurrent dual-connection WAL writes (simulating Electron GUI + MCP simultaneously)
      const dbGui = openDatabase(path.join(tmpDir, 'retro-pos.sqlite'));
      try {
        const simpleItem = (cat.data.items as Array<{ id: number; has_variants: boolean; dine_in_price_paise: number }>).find(
          (i) => !i.has_variants && i.dine_in_price_paise > 0,
        )!;
        const results = await Promise.all([
          callTool(server, 'pos_save_open_order', {
            channel: 'DINE_IN',
            orderMode: 'TABLE_TAB',
            tableNumber: 'T3',
            staffId: 1,
            items: [{ menuItemId: simpleItem.id, qty: 1 }],
          }),
          Promise.resolve().then(() =>
            callTool(
              new RetroMcpServer(
                { name: 'gui-sim', version: '0.1.0' },
                createPosTools({
                  db: dbGui,
                  userDataDir: tmpDir,
                  defaultBackupDir: path.join(tmpDir, 'backups'),
                  receiptsDir: path.join(tmpDir, 'receipts'),
                  menuPhotosDir: path.join(tmpDir, 'menu-photos'),
                  exportsDir: path.join(tmpDir, 'exports'),
                  logoCache: new LogoRasterCache(),
                  printQueue: new PrintQueue(new VirtualPreviewTransport(path.join(tmpDir, 'vp2'))),
                  virtualPreview: true,
                }),
              ),
              'pos_save_open_order',
              {
                channel: 'DINE_IN',
                orderMode: 'TABLE_TAB',
                tableNumber: 'T4',
                staffId: 1,
                items: [{ menuItemId: simpleItem.id, qty: 1 }],
              },
            ),
          ),
        ]);
        expect(results[0].isError).toBeUndefined();
        expect(results[1].isError).toBeUndefined();
      } finally {
        dbGui.close();
      }

      // 6. After 8 wrong login tries: cooldown starts immediately AND Owner-Only recovery lock remains active after cooldown expires
      for (let i = 0; i < 8; i++) {
        await callTool(server, 'pos_verify_pin', { pin: '9999' });
      }
      const lockedImmediately = await callTool(server, 'pos_verify_pin', { pin: '1234' });
      expect(lockedImmediately.isError).toBe(true);
      expect(lockedImmediately.rawText).toContain('PIN_RATE_LIMITED');

      db.prepare(`UPDATE settings SET value = ? WHERE key = 'auth_locked_until_ms'`).run(
        String(Date.now() - 1000),
      );
      const cashierBlocked = await callTool(server, 'pos_verify_pin', { pin: '0000' });
      expect(cashierBlocked.isError).toBe(true);
      expect(cashierBlocked.rawText).toContain('OWNER_PIN_REQUIRED');

      const ownerRecover = await callTool(server, 'pos_verify_pin', { pin: '1234' });
      expect(ownerRecover.isError).toBeUndefined();

      // Repeating 8 wrong tries again triggers PIN_RATE_LIMITED cooldown
      for (let i = 0; i < 8; i++) {
        await callTool(server, 'pos_verify_pin', { pin: '9999' });
      }
      const locked = await callTool(server, 'pos_verify_pin', { pin: '1234' });
      expect(locked.isError).toBe(true);
      expect(locked.rawText).toContain('PIN_RATE_LIMITED');
    } finally {
      db.close();
    }
  });

  it('enforces strictly 4-digit PIN schemas and rejects non-4-digit PIN inputs', async () => {
    const { server, db } = createTestServer();
    try {
      const listReply = JSON.parse(
        (await server.handleMessage(JSON.stringify({ jsonrpc: '2.0', id: 40, method: 'tools/list' })))!,
      );
      const tools = listReply.result.tools as Array<{
        name: string;
        description: string;
        inputSchema: { properties: Record<string, any> };
      }>;
      const byName = new Map(tools.map((t) => [t.name, t]));

      const verifyTool = byName.get('pos_verify_pin')!;
      expect(verifyTool.description).toContain('4-digit');
      expect(verifyTool.description).toContain('Owner-Only recovery');
      expect(verifyTool.inputSchema.properties.pin).toMatchObject({
        type: 'string',
        pattern: '^\\d{4}$',
        minLength: 4,
        maxLength: 4,
      });

      const updateTool = byName.get('pos_update_staff_pin')!;
      expect(updateTool.inputSchema.properties.newPin).toMatchObject({
        type: 'string',
        pattern: '^\\d{4}$',
        minLength: 4,
        maxLength: 4,
      });

      for (const tool of tools) {
        const ownerPinSchema = tool.inputSchema.properties.ownerPin;
        if (ownerPinSchema) {
          expect(ownerPinSchema).toMatchObject({
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
          });
        }
      }

      const staffList = await callTool(server, 'pos_list_staff', { ownerPin: '1234' });
      const cashier = (staffList.data.staff as Array<{ id: number; role: string }>).find(
        (s) => s.role === 'CASHIER',
      )!;
      expect(cashier).toBeDefined();

      const badNewPin = await callTool(server, 'pos_update_staff_pin', {
        targetStaffId: cashier.id,
        newPin: '12345',
        ownerPin: '1234',
      });
      expect(badNewPin.isError).toBe(true);
      expect(badNewPin.rawText).toContain('INVALID_PIN_FORMAT');

      const badVerifyFive = await callTool(server, 'pos_verify_pin', { pin: '12345' });
      expect(badVerifyFive.isError).toBe(true);

      const badVerifyAlpha = await callTool(server, 'pos_verify_pin', { pin: 'abcd' });
      expect(badVerifyAlpha.isError).toBe(true);
    } finally {
      db.close();
    }
  });
});
