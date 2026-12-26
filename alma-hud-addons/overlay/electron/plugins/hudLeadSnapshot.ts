import { createHash } from 'node:crypto';

const providerId = 'plugin:openai-codex-auth:openai-codex';
const digest = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

interface Source {
    port: number;
    thread(): {
        id: string; isIncognito: boolean | null; model: string | null; workspaceId: string | null;
        promptAppId: string | null; metadata: Record<string, any> | null;
    } | undefined;
    provider(key: string): {
        authType: string;
        isAuthenticated(): Promise<boolean>;
        getModels(): Promise<{ id: string }[]>;
        supportsMultiAccount?: boolean;
        getAccounts?(): Promise<{ id: string; isRateLimited?: boolean }[]>;
    } | undefined;
    enabled(key: string): string[];
    deepseek(): {
        id: string; type: string; enabled: boolean; models: string[]; availableModels: { id: string }[];
        baseURL: string | null; customHeaders: string | null; keyRoutes: unknown[] | null;
        apiKey: string; updatedAt: string;
    } | undefined;
    readings(): unknown;
    agy(): { binary:string; row: {
        id:string; type:string; enabled:boolean; updatedAt:string; models:string[];
        availableModels:{id:string;customHeaders?:string|null;extraBody?:string|null}[];
        acpEnv:Record<string,string>|null; acpAuthMethodId:string|null; acpApiProviderId:string|null;
        acpModelMapping:unknown; apiKey:string; keyRoutes:unknown[]|null; customHeaders:string|null;
        acpMcpServerIds:string[]|null;
    }} | undefined;
}

function ordinary(id: string, src: Source) {
    const t = src.thread();
    const m = t?.metadata ?? {};
    if (!t || t.id !== id || t.isIncognito !== false || t.promptAppId || m.isolated || m.leadParentId ||
        m.teamChannel || m.botLane || m.personalRun || m.isCron || m.cronFor) return;
    const g = m.goal;
    if (!g || !Number.isSafeInteger(g.setAt) || g.setAt <= 0 || typeof g.condition !== 'string' ||
        !g.condition.trim() || g.pausedAt || g.achievedAt) return;
    return {
        threadId: id,
        projectId: digest('project', t.workspaceId ?? ['no-workspace', id]),
        // In-place edits preserve setAt. Do not include turn counters or evaluator prose.
        goalItemId: digest('goal', id, g.setAt),
        goalVersion: digest('version', g.setAt, g.condition),
        selection: digest('selected', t.model),
        selected: t.model?.startsWith(providerId + ':') ? t.model.slice(providerId.length + 1) : null,
    };
}

// Only the dedicated provider is eligible. Never forward credentials, use
// an alternate key route, or contact the billing service from the plugin.
function flashEvidence(src: Source) {
    const p = src.deepseek();
    if (p?.id !== 'deepseek' || p.type !== 'deepseek' || p.enabled !== true ||
        !p.apiKey?.trim() || !p.updatedAt || p.keyRoutes?.length || p.customHeaders?.trim() ||
        (p.baseURL && !/^https:\/\/api\.deepseek\.com(?:\/v1)?\/?$/.test(p.baseURL)) ||
        p.models.filter(k => k === 'deepseek-flash').length !== 1 ||
        p.availableModels.filter(m => m.id === 'deepseek-flash').length !== 1) return;
    const data = src.readings() as {providers?: {checkedAt:string;billing?:{id:string;currency:string;amount:number}[]}[]};
    const readings = data?.providers?.flatMap(row => (row.billing ?? []).filter(b =>
        typeof b.id === 'string' && b.id.startsWith('deepseek:') && b.id.endsWith(':platform:normal:CNY') &&
        b.currency === 'CNY').map(b => ({id:b.id, amount:b.amount, at:Date.parse(row.checkedAt)})));
    if (readings?.length !== 1) return;
    const {id, amount, at} = readings[0];
    if (!Number.isFinite(at) || at > Date.now() || Date.now()-at > 900000 ||
        !Number.isFinite(amount) || amount <= 0 || !Number.isFinite(Date.parse(p.updatedAt)) ||
        at < Date.parse(p.updatedAt)) return;
    return { model:'deepseek:deepseek-flash', currency:'CNY', amount, at,
        binding:digest('native-deepseek',p.id,p.updatedAt,p.baseURL,id) };
}

async function subscriptions(src: Source, selected: string | null) {
    const auth = src.provider(providerId);
    if (auth?.authType !== 'oauth' || await auth.isAuthenticated() !== true ||
        !auth.supportsMultiAccount || !auth.getAccounts) return;
    const accounts = await auth.getAccounts();
    if (!accounts.length || !accounts.every(a => typeof a.id === 'string' && a.id.trim()) ||
        !accounts.some(a => a.isRateLimited !== true) || new Set(accounts.map(a => a.id)).size !== accounts.length) return;
    const registered = await auth.getModels();
    const models = src.enabled(providerId).filter(k => /^gpt-6\.[123]$/.test(k) &&
        registered.filter(m => m.id === k).length === 1);
    if (src.provider(providerId) !== auth || !models.length || new Set(models).size !== models.length ||
        (selected !== null && !models.includes(selected))) return;
    return { models:models.sort(), pool:digest('oauth',providerId,accounts.map(a=>a.id).sort()), accountCount:accounts.length };
}

function agySource(src:Source) {
    const matched=src.agy();
    if(!matched?.binary)return;
    const p=matched.row;
    if (p.id!=='antigravity-acp' || p.type!=='acp' || p.enabled!==true || !p.updatedAt ||
        p.apiKey?.trim() || p.acpApiProviderId || p.acpAuthMethodId || p.keyRoutes?.length ||
        p.customHeaders?.trim() || Object.keys(p.acpEnv??{}).length || p.acpMcpServerIds?.length ||
        Object.keys(p.acpModelMapping??{}).length) return;
    const names=['gemini-4-neon','gemini-4-carbon','gemini-pro-orchestrator-neon','gemini-pro-orchestrator'];
    const models=names.filter(k=>{
        const matches=p.availableModels.filter(m=>m.id===k);
        return p.models.filter(m=>m===k).length===1 && matches.length===1 &&
            !matches[0].customHeaders?.trim() && !matches[0].extraBody?.trim();
    }).map(k=>p.id+':'+k);
    if(!models.length)return;
    return {models,providerId:p.id,binding:digest('agy acp',matched.binary,p.id,p.updatedAt)};
}

export async function readHudLeadSnapshot(id: string, src: Source) {
    const parent = ordinary(id, src);
    if (!parent) return { unavailable: '需要普通本机会话及未暂停、未完成的原生目标' };
    const subscription = await subscriptions(src,parent.selected).catch(()=>undefined);
    let flash: ReturnType<typeof flashEvidence>;
    try { flash=flashEvidence(src); } catch { flash=undefined; }
    if (JSON.stringify(parent)!==JSON.stringify(ordinary(id,src))) return;
    let agy:ReturnType<typeof agySource>;
    try { agy=agySource(src); } catch { agy=undefined; }
    if (!subscription && !flash && !agy) return { unavailable:'未核实可用订阅，且 Flash 专用渠道、启用状态或近期可用余额不足' };
    return { ...parent, port:src.port, providerId, flash, agy,
        models:subscription?.models ?? [], pool:subscription?.pool ?? null, accountCount:subscription?.accountCount ?? 0 };
}
