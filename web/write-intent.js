import { isPlainObject } from "./dom.js";
function isWriteIntent(value) {
    return (isPlainObject(value) &&
        typeof value.clientRequestId === "string" &&
        typeof value.draft === "boolean" &&
        typeof value.body === "string" &&
        (value.title === undefined || typeof value.title === "string") &&
        (value.operationId === undefined || typeof value.operationId === "string"));
}
function isSealedIntent(value) {
    return (isPlainObject(value) &&
        typeof value.id === "string" &&
        value.key instanceof CryptoKey &&
        value.iv instanceof Uint8Array &&
        value.bytes instanceof ArrayBuffer);
}
let connection;
function database() {
    return connection ??= new Promise((resolve, reject) => {
        const request = indexedDB.open("wayfinder-write-recovery", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("pending");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}
function partition(access) {
    if (!access.principalId)
        throw new Error("无法核实授权身份");
    return [access.bindingId, access.platform, access.host, access.authGeneration, access.principalId];
}
async function removeRange(range) {
    const db = await database();
    await new Promise((resolve, reject) => {
        const tx = db.transaction("pending", "readwrite");
        tx.objectStore("pending").delete(range);
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
    });
}
export function clearWriteIntents(access, project) {
    const prefix = partition(access);
    if (project != null)
        prefix.push(String(project));
    return removeRange(IDBKeyRange.bound(prefix, [...prefix, []]));
}
// One unacknowledged intent per target. Commit before dispatch and never remove another tab's intent.
export function intentSlot(access, project, iid) {
    const slot = [...partition(access), String(project), iid ?? "new-issue"];
    const encoder = new TextEncoder();
    const additionalData = encoder.encode(JSON.stringify(slot));
    const transact = async (edit) => {
        const db = await database();
        return new Promise((resolve, reject) => {
            const tx = db.transaction("pending", edit ? "readwrite" : "readonly");
            const store = tx.objectStore("pending");
            const request = store.get(slot);
            request.onsuccess = () => edit?.(store, isSealedIntent(request.result) ? request.result : undefined);
            tx.oncomplete = () => resolve(isSealedIntent(request.result) ? request.result : undefined);
            tx.onabort = () => reject(tx.error ?? new Error("另一页已有待核对的操作，请先刷新。"));
        });
    };
    return {
        async save(intent, replacing) {
            const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
            const iv = crypto.getRandomValues(new Uint8Array(12));
            const bytes = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData }, key, encoder.encode(JSON.stringify(intent)));
            const id = intent.clientRequestId;
            await transact((store, prior) => {
                if (prior && prior.id !== id && prior.id !== replacing)
                    store.transaction.abort();
                else
                    store.put({ id, key, iv, bytes }, slot);
            });
        },
        async load() {
            // Generations increase monotonically within one binding. Never purge a newer tab's data.
            await removeRange(IDBKeyRange.bound(slot.slice(0, 3), slot.slice(0, 4), false, true));
            const record = await transact();
            if (!record)
                return;
            const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv: record.iv, additionalData }, record.key, record.bytes);
            const parsed = JSON.parse(new TextDecoder().decode(decrypted));
            return isWriteIntent(parsed) ? parsed : undefined;
        },
        async clear(id) {
            await transact((store, prior) => {
                if (prior?.id === id)
                    store.delete(slot);
            });
        },
    };
}
