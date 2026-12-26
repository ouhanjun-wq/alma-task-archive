// Only a live, paired E2E responder can grant a phone Screen socket.
// Never use User-Agent, URL options, loopback alone or a JSON role as authority.
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { WebSocket } from 'ws';

const header = 'x-alma-screen-upgrade';
type Grant = { device: string; path: string; alive: () => boolean };
const pending = new Map<string, Grant>();
const admitted = new WeakMap<WebSocket, Grant>();
const valid = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(v);

export class PhoneTunnel {
    private device = '';
    private active = true;
    observe(headers: unknown) {
        if (!headers || typeof headers !== 'object') return;
        for (const [key, value] of Object.entries(headers)) {
            if (key.toLowerCase() !== 'x-alma-device') continue;
            if (!valid(value) || (this.device && this.device !== value)) this.active = false;
            else this.device = value;
        }
    }
    destroy() {
        this.active = false;
    }
    upgrade(path: string) {
        if (!this.active || !this.device || path.split('?')[0] !== '/ws/screen') return undefined;
        const key = randomUUID();
        pending.set(key, { path, device: this.device, alive: () => this.active });
        setTimeout(() => pending.delete(key), 5000).unref();
        return { [header]: key };
    }
}

export function admitPhone(ws: WebSocket, req: IncomingMessage, paired: (device: string) => boolean) {
    const key = req.headers[header];
    if (typeof key !== 'string' || (req.socket.remoteAddress !== '127.0.0.1' && req.socket.remoteAddress !== '::ffff:127.0.0.1'))
        return false;
    const grant = pending.get(key);
    pending.delete(key);
    if (!grant || grant.path !== req.url || !grant.alive()) return false;
    try {
        if (!paired(grant.device)) return false;
    } catch {
        return false;
    }
    admitted.set(ws, grant);
    return true;
}

let grantedAt = -Infinity;
export function screenAccessChanged(granted: boolean) {
    grantedAt = granted ? performance.now() : -Infinity;
}
export function screenFailure(ws: WebSocket) {
    if (process.platform !== 'darwin') return '';
    if (ws.readyState !== ws.OPEN || !admitted.get(ws)?.alive()) return 'phone_auth_required';
    return performance.now() - grantedAt < 15000 ? '' : 'screen_permission_required';
}
export function screenDenied(ws: WebSocket, code = screenFailure(ws)) {
    if (!code) return false;
    if (ws.readyState === ws.OPEN) {
        const message =
            code === 'phone_auth_required'
                ? '需要已配对手机的认证连接，请在手机上重新连接。'
                : 'Mac 未确认 Alma 的屏幕录制权限。请在 Mac 系统设置的隐私与安全性中检查屏幕与系统音频录制权限，再从手机打开远程桌面。';
        ws.send(JSON.stringify({ type: 'error', code, message, retryable: false }));
        ws.close(1008, code);
    }
    return true;
}
export const wasPhone = (ws: WebSocket) => admitted.has(ws);
