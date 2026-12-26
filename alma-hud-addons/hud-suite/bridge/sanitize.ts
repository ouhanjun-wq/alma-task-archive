import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const HOME = os.homedir();

export const ALLOWED_READ_ROOTS = [
  path.join(HOME, 'AI-Collab'),
  path.join(HOME, '.ai-collab'),
  path.join(HOME, 'Library', 'Application Support', 'local.aicollab.hudchat'),
  path.join(HOME, 'Documents', 'Alma'),
];

export const TEXT_READ_EXTS = new Set([
  '.md', '.txt', '.json', '.csv', '.rtf', '.log', '.yml', '.yaml',
]);

export const MAX_PACKET_BYTES = 16 * 1024 * 1024;
export const MAX_AVATAR_BYTES = 128 * 1024;

const EMAIL_RE = /[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}/g;
const SECRET_RE = /(?:-----BEGIN [\w ]*PRIVATE KEY-----[\s\S]*?-----END [\w ]*PRIVATE KEY-----|(?:\bsk|ghp|gho|xoxb|xoxp|AIza)[-_][A-Za-z0-9_-]{10,}|\b(?:Bearer|bearer)\s+[A-Za-z0-9._-]{16,})/g;
const KV_SECRET_RE = /((?:api[_ -]?key|access[_ -]?token|password|secret|cookie|authorization)\s*[:=]\s*['"]?)[^\s'",;]{8,}/gi;

export function redactText(input: unknown, maskEmails = true): string {
  if (input === null || input === undefined) return '';
  let s = String(input);
  s = s.replace(SECRET_RE, '[凭据已脱敏]');
  s = s.replace(KV_SECRET_RE, '$1[已脱敏]');
  if (maskEmails) {
    s = s.replace(EMAIL_RE, '本地账号');
  }
  return s;
}

export function maskAccount(label: unknown, maskEmails = true): string {
  if (!label) return '本地账号';
  const s = String(label).trim();
  if (!s) return '本地账号';
  if (maskEmails && EMAIL_RE.test(s)) {
    EMAIL_RE.lastIndex = 0;
    return '本地账号';
  }
  EMAIL_RE.lastIndex = 0;
  return redactText(s, maskEmails);
}

export function redactDeep<T>(val: T, maskEmails = true): T {
  if (typeof val === 'string') return redactText(val, maskEmails) as unknown as T;
  if (Array.isArray(val)) return val.map((item) => redactDeep(item, maskEmails)) as unknown as T;
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (k === 'account' || k === 'email' || k === 'accountEmail') {
        out[k] = typeof v === 'string' ? maskAccount(v, maskEmails) : v;
      } else {
        out[k] = redactDeep(v, maskEmails);
      }
    }
    return out as T;
  }
  return val;
}

export function validateSessionId(id: string): boolean {
  return typeof id === 'string' && /^[a-zA-Z0-9_-][a-zA-Z0-9:_-]{0,96}$/.test(id);
}

export function validateTaskId(id: string): boolean {
  return typeof id === 'string' && /^task:[0-9a-f]{18}$/.test(id);
}

export function safeReadTextPacket(rawPath: string): { ok: true; path: string; name: string; size: number; content: string } | { ok: false; status: number; error: string } {
  if (!rawPath || typeof rawPath !== 'string' || rawPath.includes('\0')) {
    return { ok: false, status: 400, error: '路径参数无效' };
  }
  const expanded = rawPath.startsWith('~/') ? path.join(HOME, rawPath.slice(2)) : rawPath;
  if (!path.isAbsolute(expanded)) {
    return { ok: false, status: 403, error: '仅允许受控目录内的绝对路径' };
  }
  let resolved: string;
  try {
    resolved = fs.realpathSync(expanded);
  } catch {
    return { ok: false, status: 404, error: '文件不存在或无法访问' };
  }
  const inRoot = ALLOWED_READ_ROOTS.some((root) => {
    try {
      const realRoot = fs.realpathSync(root);
      return resolved === realRoot || resolved.startsWith(realRoot + path.sep);
    } catch {
      return resolved.startsWith(root + path.sep);
    }
  });
  if (!inRoot) {
    return { ok: false, status: 403, error: '拒绝读取白名单目录以外的文件' };
  }
  const ext = path.extname(resolved).toLowerCase();
  if (!TEXT_READ_EXTS.has(ext)) {
    return { ok: false, status: 403, error: `不支持直接预览 ${ext || '无后缀'} 文件类型` };
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    return { ok: false, status: 404, error: '无法读取文件属性' };
  }
  if (!stat.isFile()) {
    return { ok: false, status: 403, error: '目标不是普通文件' };
  }
  if (stat.size > MAX_PACKET_BYTES) {
    return { ok: false, status: 413, error: '文件超过 16 MB 只读预览上限' };
  }
  try {
    const content = fs.readFileSync(resolved, 'utf8');
    return {
      ok: true,
      path: resolved,
      name: path.basename(resolved),
      size: stat.size,
      content: redactText(content, true),
    };
  } catch {
    return { ok: false, status: 500, error: '文件编码非有效 UTF-8 或读取失败' };
  }
}

export interface ModelAppearance {
  names: string[];
  light: string;
  dark: string;
  iconDataUrl: string | null;
  iconFile?: string;
}

const DEFAULT_AVATAR_FILES = [
  'alma.png',
  'antigravity.png',
  'chatgpt.png',
  'claude.png',
  'cursor.png',
  'dsh-flash.png',
  'gemini.png',
  'grok.png',
  'hud-main.png',
  'HUDMain.png',
  'HUDMini.png',
  'sonnet56.png',
];

const EXCLUDED_COORD_RE = /豆特|奶蛙|协调员|dot[-_\s]?coordinator|\bcoordinator\b/i;

export function isExcludedCoordinator(rawModel: unknown, rawSource: unknown = ''): boolean {
  const m = String(rawModel || '').trim();
  const s = String(rawSource || '').trim();
  return EXCLUDED_COORD_RE.test(m) || EXCLUDED_COORD_RE.test(s);
}

export function loadAvatarDataUrls(avatarsDir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of DEFAULT_AVATAR_FILES) {
    try {
      const full = path.join(avatarsDir, name);
      const st = fs.statSync(full);
      if (st.isFile() && st.size <= MAX_AVATAR_BYTES * 2) {
        const b64 = fs.readFileSync(full).toString('base64');
        out[name] = `data:image/png;base64,${b64}`;
      }
    } catch {}
  }
  return out;
}

export function loadCustomAppearances(): Record<string, ModelAppearance> {
  const dir = path.join(HOME, 'AI-Collab', '模型外观');
  const map: Record<string, ModelAppearance> = {};
  try {
    if (!fs.existsSync(dir)) return map;
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.json')) continue;
      if (EXCLUDED_COORD_RE.test(file)) continue;
      const full = path.join(dir, file);
      if (fs.lstatSync(full).isSymbolicLink()) continue;
      const raw = JSON.parse(fs.readFileSync(full, 'utf8'));
      const names: string[] = Array.isArray(raw.names) ? raw.names.filter((x: unknown) => typeof x === 'string') : [];
      if (names.some((n) => EXCLUDED_COORD_RE.test(n))) continue;
      const light = typeof raw.light === 'string' ? raw.light : '#3057BF';
      const dark = typeof raw.dark === 'string' ? raw.dark : '#98B5FF';
      let iconDataUrl: string | null = null;
      let iconFile: string | undefined;
      if (typeof raw.icon === 'string' && !raw.icon.includes('/') && raw.icon.endsWith('.png')) {
        const iconPath = path.join(dir, raw.icon);
        try {
          const st = fs.lstatSync(iconPath);
          if (!st.isSymbolicLink() && st.isFile() && st.size <= MAX_AVATAR_BYTES) {
            iconDataUrl = `data:image/png;base64,${fs.readFileSync(iconPath).toString('base64')}`;
            iconFile = raw.icon;
          }
        } catch {}
      }
      const entry: ModelAppearance = { names, light, dark, iconDataUrl, iconFile };
      for (const n of names) {
        map[n.toLowerCase()] = entry;
      }
    }
  } catch {}
  return map;
}

export interface ModelIdentity {
  key: string;
  displayName: string;
  shortName: string;
  host: string;
  avatarKey: string;
  monoIcon: boolean;
  lightColor: string;
  darkColor: string;
}

export function resolveModelIdentity(rawModel: string, rawSource = '', customApps: Record<string, ModelAppearance> = {}): ModelIdentity {
  const m = String(rawModel || '').trim();
  const s = String(rawSource || '').toLowerCase();
  const lower = m.toLowerCase();

  if(lower.includes('orchestrator')) return {key:'antigravity',host:'antigravity',displayName:'Gemini Orchestrator (Neon)',shortName:'Neon 编排',avatarKey:'antigravity.png',monoIcon:false,lightColor:'#305DC8',darkColor:'#93B2FF'};
  if(/豆特|奶蛙|dot-coordinator/.test(lower))return {key:'alma',host:'alma',displayName:'豆特（协调员）',shortName:'豆特',avatarKey:'dot-coordinator.png',monoIcon:false,lightColor:'#A56C18',darkColor:'#FFD277'};
  if (lower.includes('deepseek') || lower.includes('dsh') || s === 'deepseek') {
    const custom = customApps[lower] || customApps['deepseek v4.1 flash'];
    const name = lower.includes('flash') ? 'DeepSeek V4.1 Flash' : (m || 'DeepSeek');
    return {
      key: 'deepseek',
      displayName: name,
      shortName: 'DeepSeek',
      host: 'deepseek',
      avatarKey: custom?.iconFile || 'dsh-flash.png',
      monoIcon: false,
      lightColor: custom?.light || '#2259CE',
      darkColor: custom?.dark || '#90B6FF',
    };
  }
  if (lower.includes('sonnet') || lower.includes('opus') || lower.includes('claude') || s.includes('claude')) {
    const custom = customApps[lower] || customApps['claude sonnet 5.6'];
    const isSonnet56 = lower.includes('5.6') || lower.includes('5-6');
    return {
      key: 'claude',
      displayName: isSonnet56 ? 'Claude Sonnet 5.6' : (m || 'Claude'),
      shortName: isSonnet56 ? 'Sonnet 5.6' : 'Claude',
      host: 'claude',
      avatarKey: isSonnet56 ? (custom?.iconFile || 'sonnet56.png') : 'claude.png',
      monoIcon: false,
      lightColor: custom?.light || '#AB5140',
      darkColor: custom?.dark || '#F39C80',
    };
  }
  if (lower.includes('codex') || lower.includes('gpt') || lower.includes('astra') || lower.includes('o3') || s === 'codex') {
    return {
      key: 'codex',
      displayName: m && m !== 'Unknown' ? m : 'Codex · GPT',
      shortName: lower.includes('astra') ? 'GPT-6.3 Astra' : 'Codex',
      host: 'codex',
      avatarKey: 'chatgpt.png',
      monoIcon: true,
      lightColor: '#087967',
      darkColor: '#69DABE',
    };
  }
  if (lower.includes('grok')) {
    return {
      key: 'grok',
      displayName: m && m !== 'Unknown' ? m : 'Grok',
      shortName: 'Grok',
      host: s === 'cursor' ? 'cursor' : 'grok',
      avatarKey: 'grok.png',
      monoIcon: true,
      lightColor: '#435371',
      darkColor: '#C2CFED',
    };
  }
  if (lower.includes('gemini') || lower.includes('neon') || lower.includes('carbon') || lower.includes('helium') || lower.includes('hydrogen') || s.includes('antigravity') || s === 'gemini') {
    const isGeminiDesktop = s === 'gemini' || lower.includes('gemini desktop');
    const isAntigravity = !isGeminiDesktop && lower.includes('antigravity') && !lower.includes('gemini');
    const short =
      isGeminiDesktop && !/neon|carbon|helium|hydrogen|flash/.test(lower) ? 'Gemini 桌面' :
      lower.includes('orchestrator-neon') || (lower.includes('orchestrator') && lower.includes('neon')) ? 'Neon 编排' :
      lower.includes('neon') ? 'Gemini Neon' :
      lower.includes('carbon') ? 'Gemini Carbon' :
      lower.includes('helium') ? 'Gemini Helium' :
      lower.includes('hydrogen') ? 'Gemini Hydrogen' :
      lower.includes('flash') ? 'Gemini Flash' :
      isAntigravity ? 'Antigravity' : 'Gemini';
    const light =
      lower.includes('carbon') ? '#5246C1' :
      lower.includes('helium') ? '#026B80' :
      lower.includes('flash') ? '#136A58' :
      isAntigravity ? '#305DC8' : '#3057BF';
    const dark =
      lower.includes('carbon') ? '#B1AAFF' :
      lower.includes('helium') ? '#62D4EB' :
      lower.includes('flash') ? '#5FD3B8' :
      isAntigravity ? '#93B2FF' : '#98B5FF';
    return {
      key: isGeminiDesktop ? 'gemini' : isAntigravity ? 'antigravity' : 'gemini',
      displayName: m && m !== 'Unknown' ? m : short,
      shortName: short,
      host: isGeminiDesktop ? 'gemini' : 'antigravity',
      avatarKey: isAntigravity ? 'antigravity.png' : 'gemini.png',
      monoIcon: false,
      lightColor: light,
      darkColor: dark,
    };
  }
  if (s === 'alma' || lower.includes('alma')) {
    return {
      key: 'alma',
      displayName: m && m !== 'Unknown' ? m : 'Alma 宿主',
      shortName: 'Alma',
      host: 'alma',
      avatarKey: 'alma.png',
      monoIcon: false,
      lightColor: '#776047',
      darkColor: '#DABD96',
    };
  }
  if (s === 'cursor' || lower.includes('cursor')) {
    return {
      key: 'cursor',
      displayName: m && m !== 'Unknown' ? m : 'Cursor',
      shortName: 'Cursor',
      host: 'cursor',
      avatarKey: 'cursor.png',
      monoIcon: true,
      lightColor: '#AF512F',
      darkColor: '#FFA67D',
    };
  }
  return {
    key: 'unknown',
    displayName: m && m !== 'Unknown' ? m : '本地会话',
    shortName: m && m !== 'Unknown' ? m.slice(0, 14) : '未知模型',
    host: s || 'alma',
    avatarKey: 'hud-main.png',
    monoIcon: false,
    lightColor: '#5A5D66',
    darkColor: '#A6A39D',
  };
}
