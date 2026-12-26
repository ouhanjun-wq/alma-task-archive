import { HUD_USER_COMMIT_HOOK, HUD_USER_COMMIT_PLUGIN, pluginHooks, type HookDefinitions } from './hooks';

export type NativeComposerIntent = Readonly<{
    optimisticId: string;
    text: string;
}>;

const nativeSendAgeMs = 5 * 60 * 1000;
const plainMetadata = new Set(['optimisticId', 'sentAtTimeZone']);
const persistedMetadata = new Set([...plainMetadata, 'source']);

function record(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function textOnly(message: unknown): string | undefined {
    const raw = record(message);
    if (!raw || raw.role !== 'user' || !Array.isArray(raw.parts) || raw.parts.length !== 1) return;
    const part = record(raw.parts[0]);
    if (part?.type !== 'text' || typeof part.text !== 'string') return;
    const text = part.text.trim();
    // Fail closed on structured references, quoted blocks, commands, and
    // markup that could contain an injected envelope or a quoted transcript.
    if (!text || text.length > 4096 || /[<>]|(?:^|\n)\s*(?:```|~~~)|@\[|alma:\/\/|^[\/]/i.test(text)) return;
    return text;
}

export function nativeComposerIntent(data: unknown, optimisticId: string | null, now = Date.now()): NativeComposerIntent | undefined {
    const frame = record(data);
    if (!frame || frame.nativeComposerCommit !== true || frame.fromQuickChat !== false || !optimisticId) return;
    if (
        ['source', 'ephemeralContext', 'hummingbirdContext', 'botId', 'roomThreadId', 'readOnly', 'replaceMessageId', 'retryOfMessageId', 'regenerate'].some(
            (key) => frame[key] != null && frame[key] !== false,
        )
    )
        return;
    const sent = /^optimistic-(\d{13})$/.exec(optimisticId);
    if (!sent || Math.abs(now - Number(sent[1])) > nativeSendAgeMs) return;
    const metadata = record(frame.userMessageMetadata);
    if (!metadata || metadata.optimisticId !== optimisticId || Object.keys(metadata).some((key) => !plainMetadata.has(key))) return;
    const text = textOnly(frame.userMessage);
    if (text) return { optimisticId, text };
}

type IntakeThread = { id: string; isIncognito?: boolean | null; metadata?: unknown };

export function mayIntakeFromThread(thread: IntakeThread | undefined, threadId: string): boolean {
    if (!thread || thread.id !== threadId || thread.isIncognito !== false) return false;
    const privacy = record(thread.metadata);
    if (thread.metadata != null && !privacy) return false;
    return privacy?.isolated === undefined || privacy.isolated === false;
}

export function committedUserInput(
    thread: IntakeThread | undefined,
    threadId: string,
    intent: NativeComposerIntent,
    row: {
        id: string;
        threadId: string;
        message: unknown;
        parentToolCallId?: string | null;
        metadata?: unknown;
    },
): HookDefinitions['chat.message.didCommitUser']['input'] | undefined {
    if (!mayIntakeFromThread(thread, threadId)) return;
    if (!row.id || row.threadId !== threadId || row.parentToolCallId) return;
    const metadata = record(row.metadata);
    if (
        !metadata ||
        metadata.source !== 'app' ||
        metadata.optimisticId !== intent.optimisticId ||
        Object.keys(metadata).some((key) => !persistedMetadata.has(key))
    )
        return;
    if (textOnly(row.message) !== intent.text) return;
    return Object.freeze({
        threadId,
        messageId: row.id,
        source: 'native-composer',
        replay: false,
        text: intent.text,
    });
}

// Off unless the isolated host is explicitly configured for intake. A
// loopback peer with an editor-shaped frame does not prove process identity.
export function hasHudUserCommitListener(
    enabled: string | undefined,
    activeThreadId: string | null | undefined,
    threadId: string,
    hasReadGrant: boolean,
): boolean {
    return (
        enabled === '1' &&
        hasReadGrant &&
        activeThreadId === threadId &&
        pluginHooks.getHooks(HUD_USER_COMMIT_HOOK).some((hook) => hook.pluginId === HUD_USER_COMMIT_PLUGIN && hook.threadId === threadId)
    );
}

export async function deliverHudUserCommit(
    enabled: string | undefined,
    activeThreadId: string | null | undefined,
    hasReadGrant: boolean,
    threadId: string,
    readThread: () => IntakeThread | undefined,
    intent: NativeComposerIntent,
    row: Parameters<typeof committedUserInput>[3],
): Promise<void> {
    if (!hasHudUserCommitListener(enabled, activeThreadId, threadId, hasReadGrant)) return;
    const input = committedUserInput(readThread(), threadId, intent, row);
    if (input) await pluginHooks.triggerFor(HUD_USER_COMMIT_PLUGIN, HUD_USER_COMMIT_HOOK, input);
}
