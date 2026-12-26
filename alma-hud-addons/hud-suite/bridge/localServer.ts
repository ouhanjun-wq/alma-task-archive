import {spawn,type ChildProcess} from 'node:child_process';
import {legion} from './legion';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { RealtimeAggregator } from './realtimeAggregator';
import type { HudChatClient } from './hudChatClient';
import type { DispatchParams } from './swarmRouting';
import type { ModelOrchestrator } from './orchestrator';
import { HOME, safeReadTextPacket, validateSessionId, validateTaskId } from './sanitize';

const HUDCHAT_ORIG_DIR = [process.env.HUD_RESOURCES_DIR,path.join(HOME,'.config/alma/plugins/hud-suite/bridge/vendor_hudchat'),path.join(HOME,'Applications/HUD 会话.app/Contents/Resources')].find((p):p is string=>!!p&&path.isAbsolute(p)&&['index.html','chat.js','read.py','Discussion/board.py'].every(f=>fs.existsSync(path.join(p,f))))!;
const HUDCHAT_STATIC_ALLOWLIST = new Set([
  'style.css', 'studio.css', 'ink.css', 'family.css', 'groups.css',
  'icons.js', 'marked.js', 'typography.js', 'dashboard.js', 'chat.js', 'studio.js', 'groups.js',
]);

const MIME_MAP: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png',
  '.html': 'text/html; charset=utf-8',
};

// No RPC field can supply a host adapter or an approval.
export function dispatchParams(input: any): DispatchParams {
  const p = input || {};
  return {
    title: p.title, prompt: String(p.prompt || ''), taskType: p.taskType,
    backend: p.backend, waveMode: p.waveMode, parentNodeId: p.parentNodeId,
    dryRun: p.dryRun !== false, allowPayPerUse: p.allowPayPerUse === true,
    requestId: p.requestId, idempotencyKey: p.idempotencyKey, planId: p.planId,
    scope: p.scope, threadId: p.threadId, taskId: p.taskId,
    goalItemId: p.goalItemId ?? undefined, goalVersion: p.goalVersion ?? undefined,
    assignments: Array.isArray(p.assignments) ? p.assignments.map((a: any) => ({
      slot: a?.slot, role: a?.role, brief: a?.brief, taskType: a?.taskType, backend: a?.backend, modelId: a?.modelId,
    })) : p.assignments,
  };
}

export interface LocalServerOptions {
  liveUsage?: () => unknown;
  dispatchGoalRuns?: () => unknown[];
  currentThreadId?: () => string;
  currentScope?: () => string;
  routingFor?: (taskType: Parameters<ModelOrchestrator['getRouting']>[0], allowPay: boolean) => Promise<unknown>;
  dispatch?: (params: DispatchParams) => ReturnType<ModelOrchestrator['dispatchTask']>;
  aggregator: RealtimeAggregator;
  hudChat: HudChatClient;
  orchestrator?: ModelOrchestrator;
  webDir: string;
  renderHtml: (bootScript: string, inlineAvatars: Record<string, string>) => string;
  inlineAvatars: Record<string, string>;
  onConfigPatch?: (patch: Record<string, unknown>) => void;
  getDesktopStatus?: () => Promise<unknown>;
  runtimeFile?: string;
}

export class LocalServer {
  private widgetTimer?:ReturnType<typeof setInterval>;
  private mini?:ChildProcess;
  private toggleReader(){
    if(this.mini){this.mini.kill();this.mini=undefined;return false}
    const child=spawn(path.join(this.opts.webDir,'../bridge/HUDReader.app/Contents/MacOS/HUDInbox'),[],{stdio:['pipe','pipe','ignore']});
    this.mini=child;
    const clear=()=>{if(this.mini===child)this.mini=undefined};
    child.on('exit',clear);child.on('error',clear);
    let buf='';
    child.stdout?.on('data',data=>{
      buf+=data;const lines=buf.split('\n');buf=lines.pop()||'';
      for(const line of lines)try{
        const jump=JSON.parse(line);
        if((validateSessionId(jump.id)||validateTaskId(jump.id))&&Number.isSafeInteger(jump.at)){
          this.broadcast('reader-jump',jump);this.opts.aggregator.emit('reader-jump',jump);
        }
      }catch{}
    });
    return true;
  }
  private server: http.Server | null = null;
  private sseClients = new Set<http.ServerResponse>();
  private port = 0;
  private readonly token = crypto.randomBytes(24).toString('hex');
  private deltaHandler: ((delta: any) => void) | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly opts: LocalServerOptions) {}

  getPort(): number {
    return this.port;
  }

  getToken(): string {
    return this.token;
  }

  getBaseUrl(): string {
    return this.port > 0 ? `http://127.0.0.1:${this.port}` : '';
  }

  getConsoleUrl(extra?: Record<string, string>): string {
    if (!this.port) return '';
    const params = new URLSearchParams({ token: this.token, ...(extra || {}) });
    return `http://127.0.0.1:${this.port}/?${params.toString()}`;
  }

  async start(): Promise<string> {
    if (this.server) return this.getConsoleUrl();

    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });

    this.widgetTimer=setInterval(()=>void this.opts.hudChat.refreshWidget().catch(()=>{}),300000);
    this.deltaHandler = (delta: any) => {
      this.broadcast('delta', { ...delta, currentThreadId: this.opts.currentThreadId?.() || '', currentScope: this.opts.currentScope?.() || '', dispatchGoalRuns:this.opts.dispatchGoalRuns?.() || [] });
    };
    this.opts.aggregator.on('delta', this.deltaHandler);

    this.pingTimer = setInterval(() => {
      for (const client of this.sseClients) {
        try { client.write(':ping\n\n'); } catch { this.sseClients.delete(client); }
      }
    }, 20000);
    if (typeof this.pingTimer.unref === 'function') this.pingTimer.unref();

    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(0, '127.0.0.1', () => {
        const addr = this.server!.address();
        if (addr && typeof addr === 'object') this.port = addr.port;
        resolve();
      });
    });

    this.writeRuntimeFile();
    return this.getConsoleUrl();
  }

  private writeRuntimeFile() {
    if (!this.opts.runtimeFile) return;
    try {
      const dir = path.dirname(this.opts.runtimeFile);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = `${this.opts.runtimeFile}.tmp-${process.pid}`;
      const payload = JSON.stringify({
        pid: process.pid,
        port: this.port,
        token: this.token,
        baseUrl: this.getBaseUrl(),
        updatedAt: Date.now(),
      });
      fs.writeFileSync(tmp, payload, { mode: 0o600 });
      fs.renameSync(tmp, this.opts.runtimeFile);
    } catch {}
  }

  private removeRuntimeFile() {
    if (!this.opts.runtimeFile) return;
    try {
      const raw = fs.readFileSync(this.opts.runtimeFile, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed.pid === process.pid) fs.unlinkSync(this.opts.runtimeFile);
    } catch {}
  }

  private workbenchState(scope: string) {
    return { ...this.opts.aggregator.getState(scope), liveUsage:this.opts.liveUsage?.(), currentThreadId: this.opts.currentThreadId?.() || '', currentScope: this.opts.currentScope?.() || '', dispatchGoalRuns:this.opts.dispatchGoalRuns?.() || [] };
  }

  pushUsage(value:unknown){ this.broadcast('hud-usage',value); }

  private broadcast(event: string, payload: any) {
    if (!this.sseClients.size) return;
    const msg = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of [...this.sseClients]) {
      try { res.write(msg); } catch { this.sseClients.delete(res); }
    }
  }

  private isAllowedHost(req: http.IncomingMessage): boolean {
    const host = String(req.headers.host || '').toLowerCase();
    return host === `127.0.0.1:${this.port}` || host === `localhost:${this.port}`;
  }

  private isAuthorized(req: http.IncomingMessage, url: URL): boolean {
    const qTok = url.searchParams.get('token');
    const auth = String(req.headers.authorization || '');
    const bTok = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const given = qTok || bTok;
    if (!given || given.length !== this.token.length) return false;
    try {
      return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(this.token));
    } catch {
      return false;
    }
  }

  private sendJson(res: http.ServerResponse, status: number, body: unknown) {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(JSON.stringify(body));
  }

  private readJsonBody(req: http.IncomingMessage): Promise<any> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      req.on('data', (ch: Buffer) => {
        total += ch.length;
        if (total > 256 * 1024) {
          reject(new Error('Body too large'));
          req.destroy();
          return;
        }
        chunks.push(ch);
      });
      req.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
        } catch (err) {
          reject(err);
        }
      });
      req.on('error', reject);
    });
  }

  private serveHudChatIndex(url: URL, res: http.ServerResponse) {
    const origIndex = path.join(HUDCHAT_ORIG_DIR, 'index.html');
    if (!fs.existsSync(origIndex)) {
      this.sendJson(res, 404, { error: '原版 HUD 会话目录未找到' });
      return;
    }
    const cfg = this.opts.aggregator.getConfig();
    const palette = url.searchParams.get('palette') || cfg.palette || 'linen';
    const theme = url.searchParams.get('theme') || cfg.theme || 'auto';
    const tokQ = encodeURIComponent(this.token);

    let html = fs.readFileSync(origIndex, 'utf8');
    // Remove strict script CSP that blocks injected same-origin shim & replace with safe self CSP
    html = html.replace(/<meta[^>]*Content-Security-Policy[^>]*>/i,
      `<meta http-equiv="Content-Security-Policy" content="default-src 'self' data:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'self'; form-action 'none'">`);

    // Inject token query on original static assets & add our shim BEFORE chat.js runs
    html = html.replace(
      /(href|src)="(?!https?:|data:)([^"]+\.(?:css|js))"/g,
      (_m, attr, file) => `${attr}="/hudchat/${file}?token=${tokQ}"`,
    );
    html = html.replace(
      /src="icons\/([^"]+)"/g,
      (_m, file) => `src="/hudchat/icons/${file}?token=${tokQ}"`,
    );

    const bootScript = `<script>window.__HUDCHAT_SHIM__ = ${JSON.stringify({
      token: this.token,
      palette,
      theme,
      motion: cfg.motion || 'auto',
      mini: url.searchParams.get('mini') === '1',
    }).replace(/</g, '\\u003c')};</script>
<script src="/hudchat/hudchat-shim.js?token=${tokQ}"></script>
<link rel="stylesheet" href="/hudchat/hudchat-embed.css?token=${tokQ}">`;

    html = html.replace('</head>', `${bootScript}\n</head>`);
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(html);
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse) {
    if (!this.isAllowedHost(req)) {
      this.sendJson(res, 403, { error: 'Forbidden host' });
      return;
    }
    const url = new URL(req.url || '/', `http://127.0.0.1:${this.port}`);

    if (url.pathname === '/api/health') {
      this.sendJson(res, 200, { ok: true, connection: this.opts.aggregator.getConnectionInfo() });
      return;
    }

    if (!this.isAuthorized(req, url)) {
      this.sendJson(res, 401, { error: 'Unauthorized: missing or invalid token' });
      return;
    }

    try {
      // Main unified workbench HTML
      if (url.pathname === '/' || url.pathname === '/index.html') {
        const boot = JSON.stringify({
          mode: 'http',
          token: this.token,
          apiBase: '',
          mini: url.searchParams.get('mini') === '1',
          edge: url.searchParams.get('edge') === '1',
          tab: url.searchParams.get('tab') || '',
        });
        const html = this.opts.renderHtml(boot, this.opts.inlineAvatars);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(html);
        return;
      }

      // Main workbench CSS / JS
      if (['/styles.css', '/app.js', '/goals.css', '/goals.js', '/workbook.js', '/workbook.css'].includes(url.pathname)) {
        const file = path.join(this.opts.webDir, url.pathname.slice(1));
        if (!fs.existsSync(file)) { this.sendJson(res, 404, { error: 'Not found' }); return; }
        const ext = path.extname(file);
        res.writeHead(200, { 'Content-Type': MIME_MAP[ext] || 'text/plain', 'Cache-Control': 'no-store' });
        res.end(fs.readFileSync(file));
        return;
      }

      // Avatars (used by both workbench and embedded HUDChat)
      if (url.pathname.startsWith('/avatars/') || url.pathname.startsWith('/hudchat/icons/')) {
        const name = path.basename(url.pathname);
        if (!/^[a-zA-Z0-9._-]+\.png$/.test(name)) {
          this.sendJson(res, 400, { error: 'Invalid icon name' });
          return;
        }
        const candidates = [
          path.join(this.opts.webDir, 'avatars', name),
          path.join(HUDCHAT_ORIG_DIR, 'icons', name),
          path.join(HOME, 'AI-Collab', '模型外观', name),
        ];
        const target = candidates.find((p) => fs.existsSync(p));
        if (!target) { this.sendJson(res, 404, { error: 'Icon not found' }); return; }
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=3600' });
        res.end(fs.readFileSync(target));
        return;
      }

      // Embedded original HUDChat HTML & assets (zero modifications to original HUDChat dir!)
      if (url.pathname === '/hudchat' || url.pathname === '/hudchat/' || url.pathname === '/hudchat/index.html') {
        this.serveHudChatIndex(url, res);
        return;
      }
      if (url.pathname.startsWith('/hudchat/')) {
        const file = path.basename(url.pathname);
        let target: string | null = null;
        if (file === 'hudchat-embed.css' || file === 'hudchat-shim.js') {
          target = path.join(this.opts.webDir, file);
        } else if (HUDCHAT_STATIC_ALLOWLIST.has(file)) {
          target = path.join(HUDCHAT_ORIG_DIR, file);
        }
        if (!target || !fs.existsSync(target)) {
          this.sendJson(res, 404, { error: 'Asset not found' });
          return;
        }
        const ext = path.extname(target);
        res.writeHead(200, { 'Content-Type': MIME_MAP[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        res.end(fs.readFileSync(target));
        return;
      }

      if(url.pathname.startsWith('/api/legion/')){
        const action=url.pathname.slice('/api/legion/'.length);
        if(req.method!==(action==='deploy'?'POST':'GET')){this.sendJson(res,405,{error:'请求方式不符'});return}
        try{
          const data=await legion(action,action==='deploy'?await this.readJsonBody(req):undefined);
          this.sendJson(res,200,data);
        }catch(e:any){this.sendJson(res,e.status||502,{error:String(e.message||e).slice(0,400)})}
        return;
      }
      if(url.pathname==='/api/reader' && req.method==='POST'){this.sendJson(res,200,{visible:this.toggleReader()});return}
      // API: full state
      if (url.pathname === '/api/tree-history') {
        const cursor=url.searchParams.get('cursor');
        try {this.sendJson(res,200,await this.opts.aggregator.treeHistory(cursor?JSON.parse(cursor):undefined))}
        catch {this.sendJson(res,503,{error:'history unavailable'})}
        return;
      }
      if (url.pathname === '/api/state') {
        const scope = url.searchParams.get('scope') || 'live';
        if (scope !== 'live' && validateTaskId(scope)) {
          const base = this.workbenchState(scope);
          const { graph, detail } = await this.opts.aggregator.buildTaskGraph(scope,true);
          this.sendJson(res, 200, { ...base, graph, activeTaskDetail: detail });
          return;
        }
        this.sendJson(res, 200, this.workbenchState('live'));
        return;
      }

      // API: SSE live stream
      if (url.pathname === '/api/stream') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        this.sseClients.add(res);
        res.write(`event: state\ndata: ${JSON.stringify(this.workbenchState('live'))}\n\n`);
        req.on('close', () => { this.sseClients.delete(res); });
        return;
      }

      // API: Agent HUD full statistics dashboard
      if (url.pathname === '/api/stats') {
        const rawRange = url.searchParams.get('range') || '30d';
        const range = (['today', '7d', '30d', '90d', '1y'].includes(rawRange) ? rawRange : '30d') as any;
        const agent = url.searchParams.get('agent') || 'all';
        const excludeCache = url.searchParams.get('excludeCache') === '1';
        const stats = await this.opts.aggregator.buildStatistics(range, agent, excludeCache);
        this.sendJson(res, 200, stats);
        return;
      }

      // API: inter-agent messages
      if (url.pathname === '/api/exchanges') {
        if(req.method!=='GET'){this.sendJson(res,405,{error:'只读接口'});return}
        const exchanges=this.opts.aggregator.buildInterAgentMessages();
        this.sendJson(res,200,{source:'agent-hud',exchanges});
        return;
      }

      // API: desktop relay status
      if (url.pathname === '/api/desktop-status') {
        const st = this.opts.getDesktopStatus ? await this.opts.getDesktopStatus() : { ok: false };
        this.sendJson(res, 200, st);
        return;
      }

      // API: live auto model routing snapshot
      if (url.pathname === '/api/routing') {
        const taskType = (url.searchParams.get('taskType') || 'general') as any;
        const requestId = url.searchParams.get('requestId') ?? undefined;
        try {
          const allowPay = url.searchParams.get('allowPay') === '1' || url.searchParams.get('allowPayPerUse') === '1';
          const routing = this.opts.routingFor
            ? await this.opts.routingFor(taskType, allowPay)
            : this.opts.orchestrator?.getRouting(taskType, allowPay) || { ok:false, error:'orchestrator unavailable' };
          this.sendJson(res, 200, { ...(routing as object), requestId });
        } catch {
          this.sendJson(res, 500, { ok: false, error: '选模暂不可用', requestId });
        }
        return;
      }

      // API: deduplicated Alma native shared context
      if (url.pathname === '/api/shared-context') {
        const taskId = url.searchParams.get('taskId') || null;
        const ctx = this.opts.orchestrator
          ? this.opts.orchestrator.getSharedContext(taskId)
          : { deduplicated: true, source: 'alma-native+task-artifacts', memoryHighlights: [], activeThreads: [], taskArtifacts: [], recentRuns: [], note: 'unavailable' };
        this.sendJson(res, 200, ctx);
        return;
      }

      // API: background auto dispatch (supports dryRun)
      if (url.pathname === '/api/dispatch' && req.method === 'POST') {
        const body = await this.readJsonBody(req);
        const requestId = body?.requestId;
        const dryRun = body?.dryRun !== false;
        if (!this.opts.dispatch) {
          this.sendJson(res, 503, { ok: false, error: '未连接可信宿主', requestId, dryRun });
          return;
        }
        try {
          const out = await this.opts.dispatch(dispatchParams(body));
          this.sendJson(res, out.ok ? 200 : 400, { ...out, requestId, dryRun });
        } catch {
          this.sendJson(res, 500, { ok: false, requestId, dryRun, uncertain: !dryRun, error: '未能确认派单结果，请先核对原单' });
          return;
        }
        this.opts.aggregator.poke('dispatch');
        return;
      }

      // API: full HUDChat native-compatible op bridge
      if (url.pathname === '/api/hudchat' && req.method === 'POST') {
        const body = await this.readJsonBody(req);
        const op = String(body?.op || 'load');
        const key = String(body?.key || '');
        if (op === 'readPacket') {
          const pkt = safeReadTextPacket(key);
          this.sendJson(res, 200, pkt.ok ? { ok: true, content: pkt.content, name: pkt.name, size: pkt.size } : { ok: false, error: pkt.error });
          return;
        }
        const out = await this.opts.hudChat.runHudChatOp(op, key);
        if (op === 'taskNote' || op === 'regroup') {
          this.opts.aggregator.poke(`hudchat:${op}`);
        }
        this.sendJson(res, 200, out);
        return;
      }

      if (url.pathname === '/api/session') {
        const id = url.searchParams.get('id') || '';
        if (!validateSessionId(id)) { this.sendJson(res, 400, { error: '会话编号无效' }); return; }
        this.sendJson(res, 200, await this.opts.hudChat.getSessionDetail(id));
        return;
      }

      if (url.pathname === '/api/task') {
        const id = url.searchParams.get('id') || '';
        if (!validateTaskId(id)) { this.sendJson(res, 400, { error: '任务编号无效' }); return; }
        this.sendJson(res, 200, await this.opts.aggregator.buildTaskGraph(id));
        return;
      }

      if (url.pathname === '/api/packet') {
        const p = url.searchParams.get('path') || '';
        const resPacket = safeReadTextPacket(p);
        if (!resPacket.ok) { this.sendJson(res, resPacket.status, { error: resPacket.error }); return; }
        this.sendJson(res, 200, resPacket);
        return;
      }

      if (url.pathname === '/api/refresh' && req.method === 'POST') {
        await this.opts.aggregator.syncNow('manual-http', true);
        this.sendJson(res, 200, this.workbenchState('live'));
        return;
      }

      if (url.pathname === '/api/config' && req.method === 'POST') {
        const patch = await this.readJsonBody(req);
        this.opts.onConfigPatch?.(patch);
        this.sendJson(res, 200, { ok: true, config: this.opts.aggregator.getConfig() });
        return;
      }

      this.sendJson(res, 404, { error: 'Unknown endpoint' });
    } catch (err: any) {
      this.sendJson(res, 500, { error: String(err?.message || 'Internal error') });
    }
  }

  dispose() {
    clearInterval(this.widgetTimer);this.mini?.kill();this.mini=undefined;
    if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }
    if (this.deltaHandler) {
      this.opts.aggregator.off('delta', this.deltaHandler);
      this.deltaHandler = null;
    }
    for (const res of this.sseClients) { try { res.end(); } catch {} }
    this.sseClients.clear();
    if (this.server) {
      const srv = this.server;
      this.server = null;
      try { (srv as any).closeAllConnections?.(); } catch {}
      try { srv.close(); } catch {}
    }
    this.removeRuntimeFile();
  }
}
