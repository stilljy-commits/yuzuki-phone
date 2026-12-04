const MANUAL_BINDINGS_KEY = 'phone-tts-volc-manual-bindings';
const OLD_HISTORY_KEY = 'phone-tts-volc-manual-history';

function readManualVolcBindings(storage) {
    const bindings = storage?.get?.(MANUAL_BINDINGS_KEY);
    return Array.isArray(bindings) ? bindings.filter(row => row?.scope && row.contactId && row.voice && row.name) : [];
}

// Replace this work's entries with its saved manual choices. Auto picks use a separate map.
export function syncManualVolcBindings(storage, scope, contacts) {
    if (!scope || !storage?.set || !Array.isArray(contacts)) return;
    if (storage.get?.(OLD_HISTORY_KEY) != null) void storage.remove?.(OLD_HISTORY_KEY);

    const next = new Map();
    for (const contact of contacts) {
        const contactId = contact?.id;
        if (!contactId) continue;
        const voice = String(contact.ttsVoices?.volcengine || '').trim();
        const name = String(contact.realName || contact.nickname || contact.name || contact.remark || '').trim();
        if (voice && name) next.set(contactId, { scope, contactId, voice, name });
    }

    const bindings = readManualVolcBindings(storage);
    const previous = bindings.filter(row => row.scope === scope);
    const unchanged = previous.length === next.size && previous.every(({ contactId, voice, name }) => {
        const current = next.get(contactId);
        return current?.voice === voice && current.name === name;
    });
    if (!unchanged) void storage.set(MANUAL_BINDINGS_KEY, [...bindings.filter(row => row.scope !== scope), ...next.values()]);
}

export function sortVoicePoolByUsage(pool, storage) {
    const usage = new Map();
    for (const { voice, name } of readManualVolcBindings(storage)) {
        if (!usage.has(voice)) usage.set(voice, []);
        usage.get(voice).push(name);
    }
    return pool.map((item, sourceIndex) => {
        const names = usage.get(item.id) || [];
        return { ...item, sourceIndex, usageCount: names.length, manualNames: [...new Set(names)] };
    }).sort((a, b) => b.usageCount - a.usageCount || a.sourceIndex - b.sourceIndex);
}
