import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { HOME, validateTaskId, redactText } from './sanitize';

const PYTHON_BIN = '/usr/bin/python3';
const DESKTOP_TURN_PY = process.env.ALMA_REVIEWED_RELAY || '';
const ALMA_CLI = path.join(process.env.ALMA_STUDIO_ROOT || path.join(HOME, 'AI-Collab', 'alma'), 'bin', 'alma');

const SEAT_BUNDLES: Record<'sonnet' | 'neon', string> = {
  sonnet: 'com.anthropic.claudefordesktop',
  neon: 'com.google.GeminiMacOS',
};

function runCmd(bin: string, args: string[], timeoutMs = 12000, stdinText?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const proc = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let settled = false;
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        code,
        stdout: Buffer.concat(out).toString('utf8').trim(),
        stderr: Buffer.concat(err).toString('utf8').trim(),
      });
    };
    const timer = setTimeout(() => {
      try { proc.kill('SIGTERM'); } catch {}
      finish(-1);
    }, timeoutMs);
    proc.stdin.on('error', () => finish(-1));
    proc.stdout.on('data', (c: Buffer) => out.push(c));
    proc.stderr.on('data', (c: Buffer) => err.push(c));
    proc.on('error', () => finish(-1));
    proc.on('close', (code) => finish(code ?? -1));
    try {
      if (stdinText !== undefined) proc.stdin.write(stdinText);
      proc.stdin.end();
    } catch {}
  });
}

export interface DesktopRelayStatus {
  ok: boolean;
  sonnet: string;
  neon: string;
  cuHelperExists: boolean;
  cuHelperPath: string;
  cuReady: boolean;
  cuMessage: string;
  cuRaw: string;
  activeTokens?: { taskId: string; token: string; seat: string; status: string }[];
}

export class DesktopRelayBridge {
  constructor(private readonly extensionPath?: string) {}
  async getStatus(taskId?: string): Promise<DesktopRelayStatus> {
    const cuAppPath = path.join(process.env.ALMA_STUDIO_ROOT || path.join(HOME, 'AI-Collab', 'alma'), 'computer-use', 'Alma Computer Use.app');
    const cuHelperExists = fs.existsSync(cuAppPath);

    const [sRes, nRes, cuRes] = await Promise.all([
      fs.existsSync(DESKTOP_TURN_PY)
        ? runCmd(PYTHON_BIN, ['-IB', DESKTOP_TURN_PY, 'guard', 'sonnet'], 5000)
        : Promise.resolve({ code: -1, stdout: 'unavailable', stderr: '' }),
      fs.existsSync(DESKTOP_TURN_PY)
        ? runCmd(PYTHON_BIN, ['-IB', DESKTOP_TURN_PY, 'guard', 'neon'], 5000)
        : Promise.resolve({ code: -1, stdout: 'unavailable', stderr: '' }),
      fs.existsSync(ALMA_CLI)
        ? runCmd(ALMA_CLI, ['cu', 'doctor', '--json'], 5000)
        : Promise.resolve({ code: -1, stdout: '', stderr: 'alma cli missing' }),
    ]);

    const cuOut = `${cuRes.stdout}\n${cuRes.stderr}`;
    const helperMissing = /NOT FOUND|helper_missing/i.test(cuOut);
    const axMissing = /ax_not_granted|accessibility.*(no|denied|false)/i.test(cuOut);
    const scMissing = /sc_not_granted|screen.*(no|denied|false)/i.test(cuOut);
    let cuReady=false;
    try { const x=JSON.parse(cuRes.stdout);cuReady=cuRes.code===0 && x.passive_permissions===true && x.accessibility===true && x.screen_recording===true; } catch {}
    const cuMessage =
      helperMissing && cuHelperExists
        ? '助手已编译（待服务端挂载）'
        : helperMissing
          ? '助手未就绪'
          : axMissing
            ? '辅助功能待授权'
            : scMissing
              ? '录屏权限待授权'
              : cuReady
                ? '后台就绪'
                : '待检测';

    const activeTokens: { taskId: string; token: string; seat: string; status: string }[] = [];
    if (taskId && validateTaskId(taskId)) {
      const dir = path.join(HOME, 'AI-Collab', '群聊', taskId.slice(5), '.桌面交接');
      try {
        if (fs.existsSync(dir)) {
          for (const f of fs.readdirSync(dir)) {
            if (!f.endsWith('.json')) continue;
            try {
              const obj = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
              activeTokens.push({
                taskId,
                token: String(obj.token || ''),
                seat: String(obj.seat || ''),
                status: String(obj.status || ''),
              });
            } catch {}
          }
        }
      } catch {}
    }

    return {
      ok: true,
      sonnet: sRes.stdout || 'unavailable',
      neon: nRes.stdout || 'unavailable',
      cuHelperExists,
      cuHelperPath: cuAppPath,
      cuReady,
      cuMessage,
      cuRaw: '',
      ...(activeTokens.length ? { activeTokens } : {}),
    };
  }

  async execute(params: {
    action: 'preflight' | 'prepare' | 'inspect_window' | 'send' | 'poll_reply' | 'complete' | 'archive';
    seat: 'sonnet' | 'neon';
    taskId?: string;
    revision?: string;
    prompt?: string;
    token?: string;
    source?: string;
    answer?: string;
    fieldRef?: string;
    sendBtnRef?: string;
    allowForegroundFallback?: boolean;
  }) {
    const { action, seat } = params;
    const bundle = (seat === 'neon' || seat === 'sonnet') && SEAT_BUNDLES[seat];
    if (!bundle) return { ok: false, error: 'seat 必须为 sonnet 或 neon' };

    if (['inspect_window','send','poll_reply','complete'].includes(action)) {
      // CLI actions take only a ref. A stale element may be rebound in another window.
      // The trusted local Computer Use operator owns input and the receipt transitions.
      const unknown = {ok:false,phase:'unknown',retry:false,
        next:'仅复查本单。由内置 Computer Use 分步核对后台窗口、原题与消息区，并用 bridge/relay_review.py 记账。'};
      if (!this.extensionPath || !params.taskId || !validateTaskId(params.taskId) ||
          !params.source || !params.revision || !params.prompt || !params.token ||
          !/^desktop:[a-f0-9]{16}$/.test(params.token)) return unknown;
      const {taskId,revision,token,source,prompt,answer}=params;
      const result=await runCmd(PYTHON_BIN,['-IB',path.join(this.extensionPath,'bridge','relay_review.py'),action],
        15000,JSON.stringify({taskId,seat,revision,token,source,prompt,answer}));
      if (result.code!==0) return unknown;
      try {
        const x=JSON.parse(result.stdout);
        if(action==='send') return {...unknown,phase:x.phase,recorded:x.status};
        if(!x.ok)return {...unknown,phase:x.phase,recorded:x.status};
        return {ok:true,phase:x.phase,status:x.status,retry:false,
          ...(action==='poll_reply' && x.phase==='verified' && typeof x.answer==='string'?{answer:x.answer}:{})};
      } catch { return unknown }
    }
    const st = await this.getStatus(params.taskId);
    const guardState = seat === 'sonnet' ? st.sonnet : st.neon;

    if (action === 'preflight') {
      return {
        ok: true,
        seat,
        bundle,
        guardState,
        cuReady: st.cuReady,
        cuMessage: st.cuMessage,
        canOperateBackground: guardState === 'background' && st.cuReady,
        nextStep:
          guardState !== 'background'
            ? `目标应用当前状态为 ${guardState}，遵循前台保护规范暂停派单。`
            : !st.cuReady
              ? st.cuHelperExists && st.cuMessage === '助手已编译（待服务端挂载）'
                ? `已编译 ${st.cuHelperPath}，但当前运行中的 bin/server.mjs 按 ../../computer-use 查找未能自动挂载。请在允许调整路径并重启 Alma 后，执行 alma cu grant 授予系统「辅助功能」和「录屏」权限。`
                : `Alma Computer Use 状态：${st.cuMessage}，请先在系统设置→隐私与安全性中授予权限。`
              : '后台基础检查通过。须由内置 Computer Use 核对目标窗口和原单，禁止自动点击。',
      };
    }

    if (action === 'prepare') {
      if (!params.taskId || !validateTaskId(params.taskId)) return { ok: false, error: '缺少有效 taskId (task:<18hex>)' };
      if (!params.revision || !params.prompt?.trim()) return { ok: false, error: '缺少 revision 或 prompt' };
      const cleanPrompt = redactText(params.prompt.trim(), true);
      const res = await runCmd(
        PYTHON_BIN,
        ['-IB', DESKTOP_TURN_PY, 'prepare', params.taskId, seat, params.revision, '--reviewed'],
        12000,
        cleanPrompt,
      );
      return {
        ok: res.code === 0,
        guardState,
        output: res.stdout,
        error: res.code !== 0 ? res.stderr || res.stdout : undefined,
      };
    }

    if (action === 'archive') {
      if (!params.taskId || !validateTaskId(params.taskId)) return { ok: false, error: '缺少有效 taskId' };
      const res = await runCmd(PYTHON_BIN, ['-IB', DESKTOP_TURN_PY, 'archive', params.taskId], 15000);
      return { ok: res.code === 0, archivedFiles: res.stdout, error: res.code !== 0 ? res.stderr : undefined };
    }

    return { ok: false, error: `未知 action: ${action}` };
  }
}
