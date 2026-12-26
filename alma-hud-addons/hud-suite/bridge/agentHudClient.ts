import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';

const MCP_BIN = '/Applications/Agent HUD.app/Contents/Resources/agent-hud-mcp';
const ENGINE_BIN = '/Applications/Agent HUD.app/Contents/Resources/agent-hud-engine';

interface PendingReq {
  resolve: (value: any) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface CacheEntry<T> {
  at: number;
  data: T;
}

export class AgentHudClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private initPromise: Promise<void> | null = null;
  private nextId = 1;
  private buf = '';
  private pending = new Map<number, PendingReq>();
  private inflight = new Map<string, Promise<any>>();
  private cache = new Map<string, CacheEntry<any>>();
  private disposed = false;
  private lastRestartAt = 0;
  private lastError: string | null = null;
  private lastOkAt: number | null = null;

  constructor(private readonly logger: { info: (m: string) => void; warn: (m: string) => void; error: (m: string) => void }) {}

  isAvailable(): boolean {
    return process.env.ALMA_ENABLE_AGENT_HUD === '1' && fs.existsSync(MCP_BIN) && fs.existsSync(ENGINE_BIN);
  }

  getHealth() {
    return {
      ok: this.lastOkAt !== null && this.lastError === null,
      available: this.isAvailable(),
      running: Boolean(this.proc && !this.proc.killed && this.proc.exitCode === null),
      lastOkAt: this.lastOkAt,
      lastError: this.lastError,
    };
  }

  private async ensureReady(): Promise<void> {
    if (this.disposed) throw new Error('AgentHudClient disposed');
    if (!this.isAvailable()) {
      this.lastError = '未检测到 Agent HUD.app 组件';
      throw new Error(this.lastError);
    }
    if (this.proc && this.proc.exitCode === null && !this.proc.killed && this.initPromise) {
      return this.initPromise;
    }
    const now = Date.now();
    if (now - this.lastRestartAt < 1500) {
      await new Promise((r) => setTimeout(r, 400));
    }
    this.lastRestartAt = Date.now();
    this.startProcess();
    return this.initPromise!;
  }

  private startProcess() {
    this.cleanupProc();
    this.buf = '';
    const proc = spawn(MCP_BIN, [], {
      env: {
        ...process.env,
        AGENTHUD_ENGINE: ENGINE_BIN,
        AGENTHUD_MCP_CLIENT: 'alma-hud-suite',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc = proc;

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => {
      this.buf += chunk;
      let idx: number;
      while ((idx = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, idx).trim();
        this.buf = this.buf.slice(idx + 1);
        if (!line) continue;
        this.handleLine(line);
      }
    });

    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', () => {});

    proc.on('exit', (code) => {
      if (this.proc === proc) {
        this.proc = null;
        this.initPromise = null;
      }
      const err = new Error(`agent-hud-mcp exited (${code ?? 'signal'})`);
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(err);
      }
      this.pending.clear();
    });

    proc.on('error', (err) => {
      this.lastError = err.message;
      this.logger.warn(`[hud-suite] agent-hud-mcp error: ${err.message}`);
    });

    this.initPromise = (async () => {
      await this.rawCall('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'alma-hud-suite', version: '2.0.0' },
      }, 6000);
      this.rawNotify('notifications/initialized');
    })().catch((err) => {
      this.lastError = err.message;
      this.cleanupProc();
      throw err;
    });
  }

  private handleLine(line: string) {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof msg.id === 'number') {
      const req = this.pending.get(msg.id);
      if (!req) return;
      this.pending.delete(msg.id);
      clearTimeout(req.timer);
      if (msg.error) {
        req.reject(new Error(msg.error.message || 'MCP error'));
      } else {
        req.resolve(msg.result);
      }
    }
  }

  private rawNotify(method: string, params?: any) {
    if (!this.proc || !this.proc.stdin.writable) return;
    try {
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) }) + '\n');
    } catch {}
  }

  private rawCall(method: string, params: any, timeoutMs = 8000): Promise<any> {
    if (!this.proc || !this.proc.stdin.writable) {
      return Promise.reject(new Error('agent-hud-mcp stdin closed'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`agent-hud-mcp timeout (${method})`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.proc!.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      } catch (err: any) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  async callTool<T = any>(name: string, args: Record<string, any> = {}, timeoutMs = 10000): Promise<T> {
    const key = `${name}:${JSON.stringify(args)}`;
    const existing = this.inflight.get(key);
    if (existing) return existing;

    const promise = (async () => {
      await this.ensureReady();
      const res = await this.rawCall('tools/call', { name, arguments: args }, timeoutMs);
      if (res?.isError) {
        const text = res?.content?.[0]?.text || `tool ${name} failed`;
        throw new Error(text);
      }
      const text = res?.content?.[0]?.text;
      if (typeof text !== 'string') throw new Error(`tool ${name} returned empty payload`);
      const parsed = JSON.parse(text) as T;
      this.lastOkAt = Date.now();
      this.lastError = null;
      return parsed;
    })().catch((err) => {
      this.lastError = String(err?.message || err);
      throw err;
    }).finally(() => {
      this.inflight.delete(key);
    });

    this.inflight.set(key, promise);
    return promise;
  }

  getSnapshot() {
    return this.callTool<any>('hud_snapshot', {}, 10000);
  }

  getHud() {
    return this.callTool<any>('get_hud', {}, 10000);
  }

  async getStatistics(
    from: string,
    to: string,
    timeZone = 'Asia/Macau',
    bucketMinutes: 15 | 30 | 60 | 1440 = 1440,
    tokenKinds: ('input' | 'output' | 'reasoning' | 'cacheRead' | 'cacheWrite')[] = ['input', 'output', 'reasoning', 'cacheRead', 'cacheWrite'],
    force = false,
  ) {
    const cacheKey = `stats:${from}:${to}:${bucketMinutes}:${tokenKinds.join(',')}`;
    if (!force) {
      const hit = this.cache.get(cacheKey);
      if (hit && Date.now() - hit.at < 1800) return hit.data;
    }
    const data = await this.callTool<any>('hud_statistics', {
      from,
      to,
      timeZone,
      bucketMinutes,
      tokenKinds,
    }, 15000);
    this.cache.set(cacheKey, { at: Date.now(), data });
    return data;
  }

  listSessions() {
    return this.callTool<any>('list_sessions', {}, 10000);
  }

  refresh() {
    this.cache.clear();
    return this.callTool<any>('hud_refresh', {}, 12000);
  }

  private cleanupProc() {
    const proc = this.proc;
    this.proc = null;
    this.initPromise = null;
    if (!proc) return;
    try { proc.stdin.end(); } catch {}
    try { proc.kill('SIGTERM'); } catch {}
    const killTimer = setTimeout(() => {
      try { if (proc.exitCode === null) proc.kill('SIGKILL'); } catch {}
    }, 300);
    if (typeof killTimer.unref === 'function') killTimer.unref();
  }

  dispose() {
    this.disposed = true;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error('AgentHudClient disposed'));
    }
    this.pending.clear();
    this.inflight.clear();
    this.cache.clear();
    this.cleanupProc();
  }
}
