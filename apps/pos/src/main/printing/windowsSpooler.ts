import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface PrintResult {
  ok: boolean;
  timedOut?: boolean;
  error?: string;
}

export interface RawPrintTransport {
  sendRaw(printerName: string, data: Buffer, signal?: AbortSignal): Promise<void>;
  needsColdCompile?(): boolean;
  warmup?(): Promise<void>;
  dispose?(): void;
}

export interface PrinterStatusResult {
  printerName: string;
  status: 'READY' | 'OFFLINE' | 'NOT_FOUND' | 'VIRTUAL_PREVIEW';
  detail?: string;
}

function encodePowerShellCommand(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

const WINDOWS_RAW_SPOOLER_PS_SCRIPT = `
$ErrorActionPreference = 'Stop'
$isWarmup = $env:RETRO_PRINTER_WARMUP -eq '1'
$isDaemon = $env:RETRO_PRINTER_DAEMON -eq '1'
$printerName = $env:RETRO_PRINTER_NAME
if (-not $isWarmup -and -not $isDaemon -and [string]::IsNullOrWhiteSpace($printerName)) {
  throw 'Printer name is required'
}
$dllPath = $env:RETRO_RAW_PRINTER_DLL
$dllHashPath = if ($dllPath) { "$dllPath.sha256" } else { $null }
if (-not ([System.Management.Automation.PSTypeName]'RawPrinterHelper').Type) {
  if ($dllPath -and (Test-Path -LiteralPath $dllPath)) {
    try {
      $item = Get-Item -LiteralPath $dllPath -Force
      if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw 'Refusing to load reparse-point DLL'
      }
      if ($dllHashPath -and (Test-Path -LiteralPath $dllHashPath)) {
        $expectedHash = (Get-Content -LiteralPath $dllHashPath -Raw).Trim().ToLowerInvariant()
        $actualHash = (Get-FileHash -LiteralPath $dllPath -Algorithm SHA256).Hash.ToLowerInvariant()
        if (-not $expectedHash -or $actualHash -ne $expectedHash) {
          throw 'Spooler DLL SHA-256 mismatch'
        }
      } else {
        throw 'Missing spooler DLL SHA-256 sidecar'
      }
      Add-Type -Path $dllPath
    } catch {
      Remove-Item -LiteralPath $dllPath -Force -ErrorAction SilentlyContinue
      if ($dllHashPath) { Remove-Item -LiteralPath $dllHashPath -Force -ErrorAction SilentlyContinue }
    }
  }
  if (-not ([System.Management.Automation.PSTypeName]'RawPrinterHelper').Type) {
    $source = @"
using System;
using System.Runtime.InteropServices;

public static class RawPrinterHelper {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFOW {
    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
  }

  [DllImport("winspool.Drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
  public static extern bool OpenPrinter([MarshalAs(UnmanagedType.LPWStr)] string szPrinter, out IntPtr hPrinter, IntPtr pd);

  [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
  public static extern bool ClosePrinter(IntPtr hPrinter);

  [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
  public static extern bool StartDocPrinter(IntPtr hPrinter, int level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOW di);

  [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
  public static extern bool EndDocPrinter(IntPtr hPrinter);

  [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
  public static extern bool StartPagePrinter(IntPtr hPrinter);

  [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
  public static extern bool EndPagePrinter(IntPtr hPrinter);

  [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
  public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, int dwCount, out int dwWritten);

  public static void SendBytes(string printerName, byte[] bytes) {
    IntPtr hPrinter = IntPtr.Zero;
    DOCINFOW di = new DOCINFOW();
    di.pDocName = "Retro POS Raw Receipt";
    di.pDataType = "RAW";

    if (!OpenPrinter(printerName, out hPrinter, IntPtr.Zero)) {
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    }
    try {
      if (!StartDocPrinter(hPrinter, 1, di)) {
        throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
      }
      try {
        if (!StartPagePrinter(hPrinter)) {
          throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        }
        try {
          IntPtr pUnmanaged = Marshal.AllocCoTaskMem(bytes.Length);
          try {
            Marshal.Copy(bytes, 0, pUnmanaged, bytes.Length);
            int written = 0;
            if (!WritePrinter(hPrinter, pUnmanaged, bytes.Length, out written) || written != bytes.Length) {
              throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
            }
          } finally {
            Marshal.FreeCoTaskMem(pUnmanaged);
          }
        } finally {
          EndPagePrinter(hPrinter);
        }
      } finally {
        EndDocPrinter(hPrinter);
      }
    } finally {
      ClosePrinter(hPrinter);
    }
  }
}
"@
    if ($dllPath) {
      $tmpDll = "$dllPath.$PID.tmp"
      Add-Type -TypeDefinition $source -Language CSharp -OutputAssembly $tmpDll -OutputType Library
      try {
        $newHash = (Get-FileHash -LiteralPath $tmpDll -Algorithm SHA256).Hash.ToLowerInvariant()
        Move-Item -LiteralPath $tmpDll -Destination $dllPath -Force
        if ($dllHashPath) {
          Set-Content -LiteralPath $dllHashPath -Value $newHash -Encoding Ascii -NoNewline
        }
        $checkItem = Get-Item -LiteralPath $dllPath -Force
        if (($checkItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
          throw 'Refusing to load reparse-point DLL'
        }
        $loadedHash = (Get-FileHash -LiteralPath $dllPath -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($loadedHash -ne $newHash) {
          throw 'Spooler DLL SHA-256 mismatch after move'
        }
        Add-Type -Path $dllPath
      } catch {
        Remove-Item -LiteralPath $tmpDll -Force -ErrorAction SilentlyContinue
        if (-not ([System.Management.Automation.PSTypeName]'RawPrinterHelper').Type) {
          Add-Type -TypeDefinition $source -Language CSharp
        }
      }
    } else {
      Add-Type -TypeDefinition $source -Language CSharp
    }
  }
}

if ($isWarmup) {
  exit 0
}
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
if ($env:RETRO_PRINTER_DAEMON -eq '1') {
  while ($null -ne ($line = [Console]::In.ReadLine())) {
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    $tabIdx = $line.IndexOf([char]9)
    if ($tabIdx -le 0) {
      [Console]::Out.WriteLine('ERR:Invalid daemon print payload')
      [Console]::Out.Flush()
      continue
    }
    $targetPrinter = $line.Substring(0, $tabIdx)
    $b64Payload = $line.Substring($tabIdx + 1).Trim()
    try {
      $bytes = [Convert]::FromBase64String($b64Payload)
      [RawPrinterHelper]::SendBytes($targetPrinter, $bytes)
      [Console]::Out.WriteLine('OK')
    } catch {
      $msg = $_.Exception.Message -replace "[\r\n]+", ' '
      [Console]::Out.WriteLine("ERR:$msg")
    }
    [Console]::Out.Flush()
  }
  exit 0
}
$b64 = [Console]::In.ReadToEnd().Trim()
$bytes = [Convert]::FromBase64String($b64)
[RawPrinterHelper]::SendBytes($printerName, $bytes)
`;

const SPOOLER_SCRIPT_HASH = createHash('sha256')
  .update(WINDOWS_RAW_SPOOLER_PS_SCRIPT)
  .digest('hex')
  .slice(0, 12);
export function resolveRawPrinterDllPath(baseDir?: string): string {
  const root = baseDir?.trim()
    ? path.resolve(baseDir.trim())
    : path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'The Retro Cafeteria POS', 'spooler');
  return path.join(root, `RetroRawPrinter-${SPOOLER_SCRIPT_HASH}.dll`);
}

export const RAW_PRINTER_DLL_PATH = resolveRawPrinterDllPath();

const WINDOWS_RAW_SPOOLER_ENCODED_CMD = encodePowerShellCommand(WINDOWS_RAW_SPOOLER_PS_SCRIPT);

const WINDOWS_PRINTER_STATUS_PS_SCRIPT = `
$ErrorActionPreference = 'Stop'
$target = $env:RETRO_PRINTER_NAME
$p = Get-CimInstance -ClassName Win32_Printer | Where-Object { $_.Name -ieq $target } | Select-Object -First 1 Name, PrinterStatus, WorkOffline, DetectedErrorState
if (-not $p) {
  Write-Output '{"found":false}'
} else {
  @{
    found = $true
    name = [string]$p.Name
    printerStatus = [int]$p.PrinterStatus
    workOffline = [bool]$p.WorkOffline
    detectedErrorState = [int]$p.DetectedErrorState
  } | ConvertTo-Json -Compress
}
`;

const WINDOWS_PRINTER_STATUS_ENCODED_CMD = encodePowerShellCommand(WINDOWS_PRINTER_STATUS_PS_SCRIPT);

/**
 * Queries the Windows Print Spooler for `printerName` readiness (or returns VIRTUAL_PREVIEW off-Windows).
 */
export function cleanPowerShellStderr(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  let text = trimmed;
  if (trimmed.startsWith('#< CLIXML')) {
    const errorLines = Array.from(trimmed.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g))
      .map((m) =>
        m[1]
          .replace(/_x000D__x000A_|_x000A_|_x000D_/g, ' ')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&amp;/g, '&')
          .trim(),
      )
      .filter(Boolean);
    text = errorLines.join(' ').trim() || 'Windows printer spooler error.';
  }
  const beforeStack =
    text.split(/\s+At line:\d+|\s+\+\s+CategoryInfo\s*:|\s+\+\s+FullyQualifiedErrorId\s*:/i)[0]?.trim() ||
    text;
  const quotedMatch = beforeStack.match(
    /Exception calling "[^"]+" with "\d+" argument\(s\):\s*"([^"]+)"/i,
  );
  const concise = (quotedMatch?.[1] ?? beforeStack).replace(/\s+/g, ' ').trim();
  return concise.length > 160 ? `${concise.slice(0, 157)}...` : concise;
}

export async function getWindowsPrinterStatus(
  printerName: string,
  options?: { virtualPreview?: boolean; timeoutMs?: number },
): Promise<PrinterStatusResult> {
  const trimmed = printerName.trim();
  if (options?.virtualPreview || process.platform !== 'win32') {
    return {
      printerName: trimmed || 'Virtual Preview',
      status: 'VIRTUAL_PREVIEW',
      detail: 'Virtual preview transport active',
    };
  }
  if (!trimmed) {
    return {
      printerName: '',
      status: 'NOT_FOUND',
      detail: 'Printer name is empty',
    };
  }

  const timeoutMs = options?.timeoutMs ?? 4000;
  return new Promise<PrinterStatusResult>((resolve) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', WINDOWS_PRINTER_STATUS_ENCODED_CMD],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        signal: controller.signal,
        env: {
          ...process.env,
          RETRO_PRINTER_NAME: trimmed,
        },
      },
    );

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer | string) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });

    const finish = (res: PrinterStatusResult) => {
      clearTimeout(timer);
      resolve(res);
    };

    child.on('error', (err) => {
      finish({
        printerName: trimmed,
        status: 'OFFLINE',
        detail: err.message,
      });
    });

    child.on('close', (code) => {
      if (code !== 0) {
        finish({
          printerName: trimmed,
          status: 'OFFLINE',
          detail: cleanPowerShellStderr(stderr) || `Printer status check exited with code ${code}`,
        });
        return;
      }

      try {
        const parsed = JSON.parse(stdout.trim()) as {
          found?: boolean;
          name?: string;
          printerStatus?: number;
          workOffline?: boolean;
          detectedErrorState?: number;
        };
        if (!parsed.found) {
          finish({
            printerName: trimmed,
            status: 'NOT_FOUND',
            detail: 'Printer queue not found in Windows Spooler',
          });
          return;
        }

        const resolvedName = parsed.name || trimmed;
        const errState = parsed.detectedErrorState ?? 0;
        const isOffline =
          Boolean(parsed.workOffline) ||
          parsed.printerStatus === 7 ||
          (errState !== 0 && errState !== 2);

        if (isOffline) {
          finish({
            printerName: resolvedName,
            status: 'OFFLINE',
            detail: parsed.workOffline
              ? 'Printer is set to Work Offline'
              : `Printer status=${parsed.printerStatus ?? 'unknown'}, error=${errState}`,
          });
          return;
        }

        finish({
          printerName: resolvedName,
          status: 'READY',
          detail: 'Connected to Windows Spooler',
        });
      } catch (err) {
        finish({
          printerName: trimmed,
          status: 'OFFLINE',
          detail: err instanceof Error ? err.message : 'Unable to parse printer status',
        });
      }
    });
  });
}

/**
 * Sends raw ESC/POS bytes directly to a Windows printer queue using winspool.drv
 * (`OpenPrinter` -> `StartDocPrinter` -> `StartPagePrinter` -> `WritePrinter` -> `EndPagePrinter` -> `EndDocPrinter` -> `ClosePrinter`).
 */
export class WindowsRawSpoolerTransport implements RawPrintTransport {
  private readonly dllPath: string;
  private warmupPromise: Promise<void> | null = null;
  private worker: ReturnType<typeof spawn> | null = null;
  private stdoutBuf = '';
  private stderrBuf = '';
  private pendingJob: {
    resolve: () => void;
    reject: (err: Error) => void;
    cleanup: () => void;
  } | null = null;

  constructor(dllDir?: string) {
    this.dllPath = resolveRawPrinterDllPath(dllDir);
  }

  needsColdCompile(): boolean {
    return process.platform === 'win32' && !fs.existsSync(this.dllPath);
  }

  dispose(): void {
    this.resetWorker('Print transport disposed');
  }

  private resetWorker(reason?: string): void {
    const child = this.worker;
    this.worker = null;
    this.stdoutBuf = '';
    const pending = this.pendingJob;
    this.pendingJob = null;
    if (pending) {
      pending.cleanup();
      pending.reject(new Error(reason || 'Windows printer spooler worker stopped'));
    }
    if (child && !child.killed) {
      try {
        child.kill();
      } catch {
        // Ignore kill errors during cleanup
      }
    }
    this.stderrBuf = '';
  }

  private ensureWorker(): ReturnType<typeof spawn> {
    if (this.worker && !this.worker.killed && this.worker.exitCode === null) {
      return this.worker;
    }
    try {
      fs.mkdirSync(path.dirname(this.dllPath), { recursive: true });
    } catch {
      // Ignore directory creation errors here; PowerShell will surface any write failure
    }
    this.stdoutBuf = '';
    this.stderrBuf = '';
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', WINDOWS_RAW_SPOOLER_ENCODED_CMD],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: {
          ...process.env,
          RETRO_PRINTER_DAEMON: '1',
          RETRO_RAW_PRINTER_DLL: this.dllPath,
        },
      },
    );
    this.worker = child;

    child.stdout?.on('data', (chunk: Buffer | string) => {
      this.stdoutBuf += chunk.toString();
      let nlIdx = this.stdoutBuf.indexOf('\n');
      while (nlIdx !== -1) {
        const line = this.stdoutBuf.slice(0, nlIdx).trim();
        this.stdoutBuf = this.stdoutBuf.slice(nlIdx + 1);
        if (line && this.pendingJob) {
          const pending = this.pendingJob;
          this.pendingJob = null;
          pending.cleanup();
          if (line === 'OK') {
            pending.resolve();
          } else {
            const errMsg = line.startsWith('ERR:') ? line.slice(4).trim() : line;
            pending.reject(new Error(errMsg || 'Windows printer spooler error'));
          }
        }
        nlIdx = this.stdoutBuf.indexOf('\n');
      }
    });

    child.stderr?.on('data', (chunk: Buffer | string) => {
      this.stderrBuf += chunk.toString();
    });

    child.stdin?.on('error', (err) => {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EPIPE' || code === 'ERR_STREAM_DESTROYED') {
        return;
      }
      if (this.worker === child) {
        this.resetWorker(err.message);
      }
    });

    child.on('error', (err) => {
      if (this.worker === child) {
        this.resetWorker(err.message);
      }
    });

    child.on('close', (code) => {
      if (this.worker === child) {
        const msg =
          cleanPowerShellStderr(this.stderrBuf) ||
          (code === 0 ? 'Windows printer spooler worker exited' : `PowerShell spooler exited with code ${code}`);
        this.resetWorker(msg);
      }
    });

    return child;
  }

  warmup(): Promise<void> {
    if (process.platform !== 'win32' || fs.existsSync(this.dllPath)) {
      return Promise.resolve();
    }
    try {
      fs.mkdirSync(path.dirname(this.dllPath), { recursive: true });
    } catch {
      // Ignore directory creation errors during speculative warmup
    }
    if (this.warmupPromise) {
      return this.warmupPromise;
    }
    this.warmupPromise = new Promise<void>((resolve) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20_000);
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', WINDOWS_RAW_SPOOLER_ENCODED_CMD],
        {
          stdio: ['ignore', 'ignore', 'ignore'],
          windowsHide: true,
          signal: controller.signal,
          env: {
            ...process.env,
            RETRO_PRINTER_WARMUP: '1',
            RETRO_RAW_PRINTER_DLL: this.dllPath,
          },
        },
      );
      const done = () => {
        clearTimeout(timer);
        this.warmupPromise = null;
        resolve();
      };
      child.on('error', done);
      child.on('close', done);
    });
    return this.warmupPromise;
  }

  sendRaw(printerName: string, data: Buffer, signal?: AbortSignal): Promise<void> {
    if (process.platform !== 'win32') {
      return Promise.reject(
        new Error('WindowsRawSpoolerTransport is only supported on win32 platforms'),
      );
    }
    if (signal?.aborted) {
      return Promise.reject(new Error('Print aborted'));
    }

    return new Promise<void>((resolve, reject) => {
      if (this.pendingJob) {
        reject(new Error('Print job already in progress'));
        return;
      }
      const child = this.ensureWorker();
      if (!child.stdin || !child.stdin.writable) {
        this.resetWorker('Printer spooler stdin is unavailable');
        reject(new Error('Printer spooler stdin is unavailable'));
        return;
      }
      const onAbort = () => {
        // Kill hung worker so the next queued job gets a fresh spooler process
        this.resetWorker('Print aborted');
      };

      signal?.addEventListener('abort', onAbort, { once: true });
      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort);
      };

      this.pendingJob = { resolve, reject, cleanup };
      const safeName = printerName.replace(/[\t\r\n]+/g, ' ').trim();
      child.stdin.write(`${safeName}\t${data.toString('base64')}\n`);
    });
  }
}

/**
 * Strips ESC/POS control sequences and raster blocks for human-readable `.txt` preview output.
 */
export function stripEscPosToReadableText(buf: Buffer): string {
  const bytes: number[] = [];
  let i = 0;
  while (i < buf.length) {
    const b = buf[i];
    if (b === 0x1b) {
      i += buf[i + 1] === 0x40 ? 2 : 3;
      continue;
    }
    if (b === 0x1d) {
      if (buf[i + 1] === 0x76 && buf[i + 2] === 0x30) {
        const xBytes = buf.readUInt16LE(i + 4);
        const yRows = buf.readUInt16LE(i + 6);
        bytes.push(...Buffer.from(`[LOGO ${xBytes * 8}x${yRows}]\n`, 'utf8'));
        i += 8 + xBytes * yRows;
        continue;
      }
      if (buf[i + 1] === 0x56) {
        const m = buf[i + 2];
        i += m === 0x41 || m === 0x42 ? 4 : 3;
        continue;
      }
      i += 3;
      continue;
    }
    bytes.push(b);
    i += 1;
  }
  return Buffer.from(bytes).toString('utf8');
}

/**
 * Writes raw ESC/POS `.bin` payloads and readable `.txt` receipts to `previewDir`
 * for non-Windows development environments and virtual preview testing.
 */
export class VirtualPreviewTransport implements RawPrintTransport {
  private seq = 0;

  constructor(private readonly previewDir: string) {}

  async sendRaw(printerName: string, data: Buffer, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      throw new Error('Print aborted');
    }
    await fs.promises.mkdir(this.previewDir, { recursive: true });
    this.seq += 1;
    const safePrinter = printerName.replace(/[^a-zA-Z0-9_-]+/g, '_') || 'printer';
    const baseName = `${String(this.seq).padStart(4, '0')}-${safePrinter}-${Date.now()}`;
    await fs.promises.writeFile(path.join(this.previewDir, `${baseName}.bin`), data, { signal });
    await fs.promises.writeFile(
      path.join(this.previewDir, `${baseName}.txt`),
      stripEscPosToReadableText(data),
      { encoding: 'utf8', signal },
    );
  }
}

/**
 * Serializes ESC/POS print jobs in strict FIFO order and enforces a per-job timeout
 * so a disconnected or hung printer never stalls checkout or subsequent jobs.
 */
export class PrintQueue {
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly transport: RawPrintTransport,
    private readonly defaultTimeoutMs = 5000,
  ) {}

  dispose(): void {
    this.transport.dispose?.();
  }

  enqueueRaw(
    printerName: string,
    payload: Buffer,
    timeoutMs = this.defaultTimeoutMs,
  ): Promise<PrintResult> {
    const runJob = (): Promise<PrintResult> => this.executeWithTimeout(printerName, payload, timeoutMs);
    const jobPromise = this.tail.then(runJob, runJob);
    this.tail = jobPromise.then(
      () => undefined,
      () => undefined,
    );
    return jobPromise;
  }

  private async executeWithTimeout(
    printerName: string,
    payload: Buffer,
    timeoutMs: number,
  ): Promise<PrintResult> {
    const effectiveTimeoutMs =
      timeoutMs === this.defaultTimeoutMs && this.transport.needsColdCompile?.()
        ? Math.max(timeoutMs, 15_000)
        : timeoutMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();

    const sendPromise = Promise.resolve()
      .then(() => this.transport.sendRaw(printerName, payload, controller.signal))
      .then(
        (): PrintResult => ({ ok: true }),
        (err: unknown): PrintResult => ({
          ok: false,
          timedOut: false,
          error: err instanceof Error ? err.message : String(err),
        }),
      );

    // Prevent late unhandled rejections if timeout wins the race first.
    sendPromise.catch(() => undefined);

    const timeoutPromise = new Promise<PrintResult>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve({
          ok: false,
          timedOut: true,
          error: `Print timed out after ${effectiveTimeoutMs}ms`,
        });
      }, effectiveTimeoutMs);
    });

    try {
      return await Promise.race([sendPromise, timeoutPromise]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
}

export function createDefaultPrintTransport(options?: {
  virtualPreview?: boolean;
  previewDir?: string;
  spoolerCacheDir?: string;
}): RawPrintTransport {
  if (options?.virtualPreview || process.platform !== 'win32') {
    const dir = options?.previewDir ?? path.join(os.tmpdir(), 'retro-pos-print-preview');
    return new VirtualPreviewTransport(dir);
  }
  const transport = new WindowsRawSpoolerTransport(options?.spoolerCacheDir);
  void transport.warmup();
  return transport;
}
