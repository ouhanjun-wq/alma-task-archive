import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { E2ESession } from '../shared/lib/relayE2E/session';

vi.mock('./handoffApprovalEndpoint', () => ({ handleHandoffApprovalRequest: () => undefined }));
vi.mock('./handoffQuestionEndpoint', () => ({ handleHandoffQuestionRequest: () => undefined }));
vi.mock('./tool-approval', () => ({ subscribeToolApprovals: () => () => {}, goToolApprovalBase: () => null }));
vi.mock('./user-question', () => ({ subscribeUserQuestions: () => () => {}, goUserQuestionBase: () => null }));
import { WebSocketServer, WebSocket } from 'ws';
import { admitPhone, PhoneTunnel, screenAccessChanged, screenDenied, screenFailure } from './phone-screen-access';
const display = { id: 1, bounds: { x: 0, y: 0, width: 1024, height: 768 }, label: 'test', scaleFactor: 1 };
vi.mock('./tools/appDirs', () => ({ computerUseSocketDir: () => '/nonexistent-test-only' }));
vi.mock('./headless/electron-shim', () => ({
    app: { isReady: () => false },
    desktopCapturer: {
        getSources: () => {
            throw Error('unexpected generic capture');
        },
    },
    powerSaveBlocker: { start: () => 1, isStarted: () => false, stop() {} },
    screen: { getAllDisplays: () => [display], getPrimaryDisplay: () => display },
    systemPreferences: {
        getMediaAccessStatus: () => auth.screen,
        isTrustedAccessibilityClient: () => auth.ax === true,
        accessibilityStatus: () => auth.ax,
    },
}));
vi.mock('./screen-linux', () => ({ detectLinuxDesktop: () => null }));
vi.mock('./screen-windows', () => ({}));
vi.mock('./system-clipboard', () => ({
    readClipboardText: async () => '',
    clipboardIsTransient: () => false,
    writeClipboardText: async () => {},
}));
vi.mock('./screen-mac-chrome', () => ({
    MacChromeControl: class {
        async read() {
            return null;
        }
    },
}));
vi.mock('./screenLockSetting', () => ({ readScreenLockSetting: async () => 'off' }));
vi.mock('./pip/computerUseActivityClock', () => ({ msSinceLastComputerUseAction: () => Infinity }));
vi.mock('./window-capture-native-host', () => ({ nativeScreenPrivacy: async () => ({}), listNativeCaptureSources: async () => [] }));
vi.mock('./iab-rtc-bridge', () => ({
    iabRtcBridge: {
        available: false,
        whenAvailable: async () => false,
        virtualDisplays: false,
        onVirtualDisplays: () => () => {},
        videoCodecs: [],
    },
}));
const auth = vi.hoisted(() => ({ screen: 'unknown', ax: null as boolean | null }));
const { RelayE2EResponder } = await import('./relay-e2e-responder');
const { computerUseManager: cu } = await import('./tools/computerUseManager');
const sent: string[] = [];
let locked = false;
Object.assign(cu, {
    isAvailable: () => true,
    ensureConnected: async () => {},
    ensureLane: async () => null,
    send: async (cmd: string) => {
        sent.push(cmd);
        if (cmd === 'shot_display' || cmd === 'shot_window') return { data: 'VEVTVA==', width: 10, height: 10 };
        if (cmd === 'session_state') return { locked };
        if (cmd === 'screen_windows') return { windows: [{ id: 9, thumb: 'VEVTVA==' }] };
        if (cmd === 'snap' || cmd === 'get_app_state') return { elements: [{ref:'e7',role:'AXButton'}] };
        return { ok: true };
    },
});
const { attachScreenLiveSocket } = await import('./screen-live');
const id = 'synthetic-device-001';
const path = '/ws/screen?display=1';
const code = 'T'.repeat(43);
const until = async (f: () => any) => {
    for (let i = 0; i < 300; i++) {
        if (f()) return;
        await new Promise((r) => setTimeout(r, 10));
    }
    throw Error('timeout ' + sent.slice(-12));
};
let revoked = false;
const server = http.createServer((_req, res) => {
    if (_req.url === '/api/mobile/push-devices' && _req.headers['x-test-deny']) res.statusCode = 403;
    res.end('ok');
});
const wss = new WebSocketServer({ server });
const live = new Set<WebSocket>();
let port: number;
beforeAll(async () => {
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
});
wss.on('connection', (ws, req) => {
    if (!admitPhone(ws, req, (device) => device === id && !revoked)) {
        screenDenied(ws, 'phone_auth_required');
        return;
    }
    live.add(ws);
    ws.once('close', () => live.delete(ws));
    attachScreenLiveSocket(ws);
});
afterAll(() => {
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    server.close();
});
async function connect(device = id, phoneScreen = true, android?: { deviceId: string; deny?: boolean }) {
    const frames: any[] = [];
    let ready = false;
    const responder = new RelayE2EResponder({ code, localPort: port, phoneScreen, send: (data) => void client.onMessage(data) });
    const client = new E2ESession({
        role: 'initiator',
        code,
        send: (data) => responder.onMessage(data),
        onReady: () => {
            ready = true;
        },
        onFrame: (f) => frames.push(f),
        onError: (e) => {
            throw Error(e);
        },
    });
    await client.start();
    await until(() => ready);
    if (device) await client.sendFrame({ t: 'hreq', id: 'notify', path: '/test', method: 'GET', headers: { 'x-alma-device': device } });
    if (android) {
        await client.sendFrame({ t: 'hreq', id: 'reg', path: '/api/mobile/push-devices', method: 'POST',
            headers: android.deny ? {'x-test-deny':'1'} : {}, b: Buffer.from(JSON.stringify({platform:'android',deviceId:android.deviceId})) });
        await until(() => frames.some(f => f.t === 'hres' && f.id === 'reg'));
    }
    await client.sendFrame({ t: 'wopen', id: 'screen', path });
    return { frames, client, responder, has: (k: string) => frames.some((f) => f.s?.includes(k)) };
}
it('rejects spoofed headers, query, replay and unpaired, team or unidentified tunnels', async () => {
    // No power feed has arrived yet.
    const forged = new WebSocket('ws://127.0.0.1:' + port + path + '&phone=true', {
        headers: { 'x-alma-device': id, 'x-alma-client': 'ios', 'x-alma-screen-upgrade': 'fake', 'x-alma-phone-proof': 'fake' },
    });
    expect(await new Promise((r) => forged.on('close', (_, why) => r(why.toString())))).toBe('phone_auth_required');
    for (const [device, phone] of [
        ['wrong0000', true],
        [id, false],
        ['', true],
    ] as const) {
        const t = await connect(device, phone);
        await until(() => t.has('phone_auth_required'));
        t.responder.destroy();
    }
    const mismatch = new PhoneTunnel();
    mismatch.observe({ 'X-Alma-Device': id });
    mismatch.observe({ 'x-alma-device': 'another-device' });
    expect(mismatch.upgrade(path)).toBeUndefined();
    const a = new PhoneTunnel();
    a.observe({ 'X-Alma-Device': id });
    const req = { headers: a.upgrade(path), url: path, socket: { remoteAddress: '127.0.0.1' } } as any;
    expect(admitPhone({} as any, req, () => true)).toBe(true);
    expect(admitPhone({} as any, req, () => true)).toBe(false);
    expect(sent).toEqual([]);
});
it('binds accepted Android body on its phone tunnel only, preserving the recording gate', async () => {
    for (const [header, phone, deviceId, deny, allowed] of [
        ['',true,id,false,true], ['',true,id,true,false], ['',false,id,false,false],
        ['',true,'unregistered',false,false], ['conflicting',true,id,false,false]
    ] as const) {
        const t = await connect(header,phone,{deviceId,deny});
        await until(() => t.has(allowed ? 'screen_permission_required' : 'phone_auth_required'));
        t.responder.destroy();
    }
    expect(sent).toEqual([]);
});
it('fails closed before calling helper for denied, unknown, stale grants', async () => {
    for (const grant of [undefined, false, true]) {
        if (grant !== undefined) screenAccessChanged(grant);
        const clock = grant ? vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 16000) : undefined;
        const t = await connect();
        await until(() => t.has('screen_permission_required'));
        clock?.mockRestore();
        expect(t.frames.some((f) => f.t === 'wmsg' && f.s?.includes('"retryable":false'))).toBe(true);
        t.responder.destroy();
    }
    expect(sent).toEqual([]);
});
it('keeps local grants independent and recovers on the next explicit task', async () => {
    const local = cu as any;
    for (const status of ['unknown', 'denied', 'restricted']) {
        auth.screen = status;
        auth.ax = null;
        const reads = await Promise.all(Array.from({length:64},()=>cu.permissions()));
        expect(reads.every(p => p.screen_recording === (status === 'denied' ? false : null))).toBe(true);
        await expect(cu.shotDisplay({out:'',phone:true} as any)).rejects.toMatchObject({code:'sc_not_granted'});
        await expect(cu.getAppState({bundle:'synthetic'})).rejects.toMatchObject({code:'sc_not_granted'});
        await expect(cu.shotWindow({out:'',window_id:9})).rejects.toMatchObject({code:'sc_not_granted'});
        await expect(cu.screenWindows({thumb_width:120})).rejects.toMatchObject({code:'sc_not_granted'});
        await expect(cu.snap({pid:123})).rejects.toMatchObject({code:'ax_not_granted'});
    }
    expect(sent).toHaveLength(0);
    auth.ax=true;
    expect((await local.snap({pid:123})).elements[0].ref).toBe('e7');
    await cu.getAppState({pid:123,include_screenshot:false});
    auth.screen='granted';
    expect((await cu.permissions()).screen_recording).toBe(true);
    await cu.shot({out:'synthetic',window_id:9});
    expect((await cu.shotDisplay({out:'synthetic'})).data).toBe('VEVTVA==');
    expect((await cu.shotWindow({out:'synthetic',window_id:9})).data).toBe('VEVTVA==');
    expect((await cu.screenWindows({thumb_width:120})).windows[0].thumb).toBe('VEVTVA==');
    await cu.appshotCapture({out_dir:'synthetic'});
    await cu.getAppState({bundle:'synthetic'});
    await local.click({ref:'e7'});await local.click({x:5,y:6,pid:123});
    await local.drag({from_x:1,from_y:2,to_x:3,to_y:4,pid:123});
    await cu.type('e7','sample');await local.typeText({text:'sample',pid:123});
    await cu.press('e7','Enter');await cu.pressKey('cmd+s',123);
    await cu.setValue('e7',42);await cu.scroll('e7','up');
    expect(sent).toEqual(expect.arrayContaining(['shot','shot_display','shot_window','screen_windows','appshot_capture','snap','get_app_state','click','drag','type','type_text','press','press_key','set_value','scroll']));
    auth.ax=false;
    await expect(local.click({ref:'e7'})).rejects.toMatchObject({code:'ax_not_granted'});
    const count=sent.length;
    auth.screen='denied';
    await expect(cu.shotWindow({out:'',window_id:9})).rejects.toMatchObject({code:'sc_not_granted'});
    await new Promise(r=>setTimeout(r,150));expect(sent.length).toBe(count);
    auth.screen='granted';await cu.shotWindow({out:'',window_id:9});
    auth.screen='unknown';auth.ax=null;
});
it('delivers phone frames, isolates local tasks, reconnects and revokes', async () => {
    screenAccessChanged(true);
    const t = await connect();
    await until(() => t.has('VEVTVA=='));
    const ws = [...live][0];
    expect(screenFailure(ws)).toBe('');
    await expect(cu.shotDisplay({out:'',phone:true} as any)).rejects.toMatchObject({code:'sc_not_granted'});
    await expect(cu.remoteInput({kind:'key',phone:true} as any)).rejects.toMatchObject({code:'phone_auth_required'});
    await cu.forPhone(ws).shotWindow({ out: '', window_id: 9 });
    await cu.forPhone(ws).screenWindows({ thumb_width: 120 });
    await t.client.sendFrame({ t: 'wmsg', id: 'screen', s: JSON.stringify({ type: 'pointer', action: 'click', x: 0.5, y: 0.5 }) });
    await until(() => sent.includes('remote_input'));
    t.responder.destroy();
    await until(() => live.size === 0);
    await expect(cu.forPhone(ws).shotDisplay({ out: '', quality: 0.5, max_width: 100 })).rejects.toMatchObject({
        code: 'phone_auth_required',
    });
    const b = await connect();
    await until(() => b.has('VEVTVA=='));
    screenAccessChanged(false);
    await until(() => b.has('screen_permission_required'));
    await until(() => !live.size);
    b.responder.destroy();
    screenAccessChanged(true);
    const c = await connect();
    await until(() => c.has('VEVTVA=='));
    revoked = true;
    for (const socket of live) socket.close(4001, 'phone removed');
    await until(() => !live.size);
    c.responder.destroy();
    const z = await connect();
    await until(() => z.has('phone_auth_required'));
    z.responder.destroy();
    const count = sent.filter((x) => x.startsWith('shot')).length;
    await new Promise((r) => setTimeout(r, 300));
    expect(sent.filter((x) => x.startsWith('shot')).length).toBe(count);
}, 12000);
