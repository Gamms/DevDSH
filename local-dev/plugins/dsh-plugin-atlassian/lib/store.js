import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
/**
 * One session file per `(serverName, url)` pair, under the harness home.
 *
 * The URL is hashed rather than interpolated: it is deployment input and must
 * never reach the filesystem as a path segment.
 */
export function sessionFileFor(serverName, url) {
    const home = process.env['DSH_HOME'] ?? join(homedir(), '.dsh');
    const digest = createHash('sha256').update(url).digest('hex').slice(0, 12);
    return join(home, '.dsh-atlassian', `${serverName}-${digest}.json`);
}
/**
 * A small JSON document with serialized read-modify-write.
 *
 * The OAuth client writes from several places (token refresh, code exchange,
 * the verifier save) and those writes can interleave with each other and with
 * a load. Every mutation goes through one promise chain so a later write never
 * resurrects a field an earlier one cleared.
 */
export class SessionStore {
    #file;
    #value = { version: 1 };
    #tail = Promise.resolve();
    constructor(file) {
        this.#file = file;
    }
    /** The file backing this store, for diagnostics. */
    get file() {
        return this.#file;
    }
    /** The most recently loaded or written value. */
    get current() {
        return this.#value;
    }
    /** Load from disk once. A missing or unreadable file is an empty session. */
    async load() {
        return this.#serialize(async () => {
            try {
                const raw = await readFile(this.#file, 'utf8');
                // Tolerate a UTF-8 BOM: a file rewritten by an external editor or a
                // PowerShell pipeline would otherwise fail to parse, and the silent
                // fallback below would discard a perfectly good client registration.
                const parsed = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
                if (typeof parsed === 'object' && parsed !== null) {
                    this.#value = { version: 1, ...parsed };
                }
            }
            catch {
                this.#value = { version: 1 };
            }
            return this.#value;
        });
    }
    /** Merge a patch into the session and persist it. */
    async patch(patch) {
        await this.#serialize(async () => {
            this.#value = { ...this.#value, ...patch };
            await this.#flush();
        });
    }
    /**
     * Drop the named fields and persist.
     *
     * Clearing is a write, not a delete: an empty document must be durable, so a
     * crash between an invalidated token and the next write cannot resurrect it.
     */
    async clear(...fields) {
        await this.#serialize(async () => {
            const next = { ...this.#value, version: 1 };
            for (const field of fields)
                delete next[field];
            this.#value = next;
            await this.#flush();
        });
    }
    /** Remove the file entirely (used by the Settings "disconnect" action). */
    async destroy() {
        await this.#serialize(async () => {
            this.#value = { version: 1 };
            try {
                await rm(this.#file, { force: true });
            }
            catch {
                // A file that cannot be removed is reported by the next write, not here.
            }
        });
    }
    async #flush() {
        await mkdir(dirname(this.#file), { recursive: true });
        await writeFile(this.#file, `${JSON.stringify(this.#value, null, 2)}\n`, {
            encoding: 'utf8',
            mode: 0o600,
        });
        // `mode` on writeFile only applies at creation; enforce it for existing files.
        try {
            await chmod(this.#file, 0o600);
        }
        catch {
            // Windows and exotic filesystems may not support POSIX modes.
        }
    }
    #serialize(work) {
        const run = this.#tail.then(work, work);
        // Keep the chain alive after a rejection without surfacing it here.
        this.#tail = run.then(() => undefined, () => undefined);
        return run;
    }
}
