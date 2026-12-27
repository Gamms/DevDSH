import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { Context } from '../../../../vendor/cordis/lib/index.js'
import { ConnectionAuthentication, HostConnectionService } from '../../../../packages/client/connection/lib/index.js'
import * as AgentCompare from '../lib/host/index.js'

test('native Connection admits only owners to AgentCompare POST routes', async () => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-compare-test-'));
    const ctx = new Context();
    const sessionId = 'compare-root';
    const agent = { session: { id: sessionId, header: {} } };
    try {
        await ctx.plugin(scope => {
            new ConnectionAuthentication(scope);
            new HostConnectionService(scope, []);
            scope.provide('agents', { create() {}, list: () => [agent] });
            scope.provide('tools', { register: () => () => {} });
        });
        await ctx.plugin(AgentCompare, { home });
        const connection = ctx.get('connection');
        const shared = connection.createSharedFetchHandler('/api');
        const guest = connection.createPeer({ principal: { kind: 'test-guest' } });
        const post = (method, body, peer = connection.browserPeer, type = 'application/json') => shared.fetch(new Request(
            `http://host/api/agent-compare/${method}`, { method: 'POST', headers: { 'content-type': type }, body },
        ), peer);
        const valid = JSON.stringify({ sessionId });
        assert.equal((await post('preferences', valid, guest)).status, 403);
        assert.equal((await post('preferences', valid, undefined, 'text/plain')).status, 415);
        assert.equal((await post('preferences', '[]')).status, 400);
        assert.equal((await post('preferences', ' '.repeat(256 * 1024 + 1))).status, 413);
        const prefs = await post('preferences', valid);
        assert.equal(prefs.status, 200);
        assert.equal((await prefs.json()).ok, true);
        const latest = await post('latest', valid);
        assert.equal(latest.status, 200);
        assert.deepEqual(await latest.json(), { ok: true, value: null });
    } finally {
        await ctx.fiber.dispose();
        await rm(home, { recursive: true, force: true });
    }
});

test('browser bundle registers its session seats and shell overlay', async () => {
    const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
    let loaded;
    runInNewContext(source, { window: { __ModuleLoader__: { load: bundle => { loaded = bundle; } } } });
    assert.equal(loaded.id, 'dsh-agent-compare');
    const plugin = loaded.factory(name => {
        assert.equal(name, 'react');
        return { createContext: () => ({}), createElement: () => ({}), memo: component => component };
    });
    const registrations = new Map();
    plugin.apply({ slots: {
        inject: (_name, register) => register(),
        register: (options, component) => {
            registrations.set(options.name, options);
            assert.equal(typeof component, 'function');
            return () => registrations.delete(options.name);
        },
    } });
    assert.equal(registrations.get('conversation.input.right').inject('root-1').sessionId, 'root-1');
    assert.equal(registrations.get('conversation.input.dock').inject('root-1').sessionId, 'root-1');
    assert.equal(registrations.get('conversation.chat.commandview').key, 'ab');
    assert.equal(registrations.get('shell.overlay').id, 'agent-compare');
});
