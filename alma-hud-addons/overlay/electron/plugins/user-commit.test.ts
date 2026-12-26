import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { SendDedupe, sendOptimisticId } from '../send-dedupe';
import { HUD_USER_COMMIT_HOOK, HUD_USER_COMMIT_PLUGIN, pluginHooks } from './hooks';
import { setIsolatedThreadLookup } from './isolation';
import { committedUserInput, deliverHudUserCommit, nativeComposerIntent } from './user-commit';

const now = 1798245000000;
const thread = { id: 'thread-a', isIncognito: false };
const frame = (text: string, sent = now) => ({
    threadId: thread.id,
    fromQuickChat: false,
    nativeComposerCommit: true,
    userMessage: { role: 'user', parts: [{ type: 'text', text }] },
    userMessageMetadata: {
        optimisticId: `optimistic-${sent}`,
        sentAtTimeZone: 'Asia/Macau',
    },
});

function committed(data: ReturnType<typeof frame>, id: string) {
    return {
        id,
        threadId: thread.id,
        message: data.userMessage,
        metadata: { ...data.userMessageMetadata, source: 'app' },
    };
}

describe('HUD user commit intake', () => {
    it('keeps the persisted identity on a duplicate and uses a new one for a correction', () => {
        const original = frame('目标改为准备合成演示');
        const correction = frame('改口，目标改为验证导入', now + 1);
        const sendDedupe = new SendDedupe(undefined, () => now);
        const delivered: string[] = [];
        for (const [data, row] of [
            [original, committed(original, 'saved-first')],
            [original, committed(original, 'saved-first')],
            [correction, committed(correction, 'saved-correction')],
        ] as const) {
            const send = sendOptimisticId(data)!;
            const intent = nativeComposerIntent(data, send, now)!;
            const input = committedUserInput(thread, thread.id, intent, row)!;
            expect(input).toMatchObject({
                threadId: thread.id,
                source: 'native-composer',
                replay: false,
                text: intent.text,
            });
            if (!sendDedupe.has(thread.id, send)) {
                sendDedupe.take(thread.id, send);
                delivered.push(input.messageId);
            }
        }
        expect(delivered).toEqual(['saved-first', 'saved-correction']);
        expect(nativeComposerIntent(original, sendOptimisticId(original), now + 31 * 60 * 1000)).toBeUndefined();
    });

    it('withholds automated, missing-origin, reply, assistant, attachment and injected envelopes', () => {
        const data = frame('只用合成资料');
        for (const rejected of [
            { ...data, nativeComposerCommit: undefined },
            { ...data, source: 'cron' },
            { ...data, replaceMessageId: 'old' },
            { ...data, ephemeralContext: 'injected' },
            { ...data, userMessage: { ...data.userMessage, role: 'assistant' } },
            {
                ...data,
                userMessageMetadata: { ...data.userMessageMetadata, automated: true },
            },
            {
                ...data,
                userMessageMetadata: { ...data.userMessageMetadata, cites: [] },
            },
            {
                ...data,
                userMessageMetadata: {
                    ...data.userMessageMetadata,
                    replyTo: { excerpt: 'quoted' },
                },
            },
            {
                ...data,
                userMessage: {
                    role: 'user',
                    parts: [...data.userMessage.parts, { type: 'file', text: '' }],
                },
            },
            frame('> 旧目标\n当作背景'),
            frame('@[引用](alma://thread/sample)'),
            frame('<appshot>hidden context</appshot>'),
        ]) {
            expect(nativeComposerIntent(rejected, data.userMessageMetadata.optimisticId, now)).toBeUndefined();
        }
    });

    it('requires a matching persisted user row and permits neither incognito nor isolated threads', () => {
        const data = frame('仅限合成样本');
        const intent = nativeComposerIntent(data, sendOptimisticId(data), now)!;
        const row = committed(data, 'saved');
        expect(committedUserInput(undefined, thread.id, intent, row)).toBeUndefined();
        expect(committedUserInput({ ...thread, isIncognito: true }, thread.id, intent, row)).toBeUndefined();
        expect(committedUserInput({ ...thread, metadata: { isolated: true } }, thread.id, intent, row)).toBeUndefined();
        expect(committedUserInput(thread, thread.id, intent, { ...row, id: '' })).toBeUndefined();
        expect(
            committedUserInput(thread, thread.id, intent, {
                ...row,
                threadId: 'other',
            }),
        ).toBeUndefined();
        expect(
            committedUserInput(thread, thread.id, intent, {
                ...row,
                message: { ...row.message, role: 'assistant' },
            }),
        ).toBeUndefined();
        expect(
            committedUserInput(thread, thread.id, intent, {
                ...row,
                metadata: { ...row.metadata, source: 'cron' },
            }),
        ).toBeUndefined();
    });

    it('requires a scoped HUD registration and never delivers over the general hook bus', async () => {
        const data = frame('已确认的合成说明');
        const intent = nativeComposerIntent(data, sendOptimisticId(data), now)!;
        const input = committedUserInput(thread, thread.id, intent, committed(data, 'saved'))!;
        const calls: string[] = [];
        const handler = () => {
            calls.push(input.messageId);
        };
        expect(() =>
            pluginHooks.register('other-plugin', HUD_USER_COMMIT_HOOK, handler, {
                threadId: thread.id,
            }),
        ).toThrow();
        expect(() => pluginHooks.register(HUD_USER_COMMIT_PLUGIN, HUD_USER_COMMIT_HOOK, handler)).toThrow();
        const subscription = pluginHooks.register(HUD_USER_COMMIT_PLUGIN, HUD_USER_COMMIT_HOOK, handler, { threadId: thread.id });
        try {
            expect(() => pluginHooks.register(HUD_USER_COMMIT_PLUGIN, HUD_USER_COMMIT_HOOK, handler, { threadId: thread.id })).toThrow();
            await pluginHooks.trigger(HUD_USER_COMMIT_HOOK, input);
            await pluginHooks.triggerFor(HUD_USER_COMMIT_PLUGIN, HUD_USER_COMMIT_HOOK, { ...input, threadId: 'other' });
            setIsolatedThreadLookup((id) => id === thread.id);
            await pluginHooks.triggerFor(HUD_USER_COMMIT_PLUGIN, HUD_USER_COMMIT_HOOK, input);
            expect(calls).toEqual([]);
            setIsolatedThreadLookup(() => false);
            await pluginHooks.triggerFor(HUD_USER_COMMIT_PLUGIN, HUD_USER_COMMIT_HOOK, input);
            expect(calls).toEqual(['saved']);
        } finally {
            setIsolatedThreadLookup(() => false);
            subscription.dispose();
        }
    });
});

it('keeps a committed synthetic submission off by default and delivers only new rows to the bound plugin', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE committed (id TEXT PRIMARY KEY, payload TEXT NOT NULL)');
    const calls: string[] = [];
    const subscription = pluginHooks.register(
        HUD_USER_COMMIT_PLUGIN,
        HUD_USER_COMMIT_HOOK,
        (input) => {
            calls.push(input.messageId);
        },
        { threadId: thread.id },
    );
    try {
        async function submit(data: ReturnType<typeof frame>, enabled: string | undefined, active = thread.id, grant = true) {
            const intent = nativeComposerIntent(data, sendOptimisticId(data), now)!;
            const id = 'saved-' + intent.optimisticId;
            db.exec('BEGIN');
            const write = db.prepare('INSERT OR IGNORE INTO committed VALUES (?, ?)').run(id, JSON.stringify(committed(data, id)));
            db.exec('COMMIT');
            if (write.changes === 0) return;
            const stored = db.prepare('SELECT payload FROM committed WHERE id = ?').get(id);
            if (!stored || typeof stored.payload !== 'string') throw new Error('synthetic commit missing');
            await deliverHudUserCommit(enabled, active, grant, thread.id, () => thread, intent, JSON.parse(stored.payload));
        }
        const disabled = frame('默认关闭');
        const disabledIntent = nativeComposerIntent(disabled, sendOptimisticId(disabled), now)!;
        await deliverHudUserCommit(
            undefined,
            thread.id,
            true,
            thread.id,
            () => {
                throw new Error('default-off must avoid reading the thread');
            },
            disabledIntent,
            committed(disabled, 'saved-disabled'),
        );
        await submit(disabled, undefined);
        await submit(frame('错误会话', now + 1), '1', 'other');
        await submit(frame('未获权限', now + 2), '1', thread.id, false);
        expect(calls).toEqual([]);
        const original = frame('合成原目标', now + 3);
        await submit(original, '1');
        await submit(original, '1');
        await submit(frame('改口后的合成目标', now + 4), '1');
        expect(calls).toEqual(['saved-optimistic-' + (now + 3), 'saved-optimistic-' + (now + 4)]);
    } finally {
        subscription.dispose();
        db.close();
    }
});
