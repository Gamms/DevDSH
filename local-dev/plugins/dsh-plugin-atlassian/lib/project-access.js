function service(ctx, name) {
    try { return ctx?.get?.(name) ?? ctx?.[name]; } catch { return undefined; }
}

export function projectAccess(ctx, target) {
    const presets = service(ctx, 'projectPresets');
    if (!presets) return { enabled: true, openspecEnabled: service(ctx, 'openSpecWorkflow')?.enabledFor(target) === true, managed: false };
    if (!target) return { enabled: false, openspecEnabled: false, managed: true };
    const features = presets.featuresFor(target);
    return { enabled: features.atlassian === true, openspecEnabled: features.openspec === true && service(ctx, 'openSpecWorkflow')?.enabledFor(target) === true, managed: true };
}

export function requireProjectAccess(ctx, target) {
    if (!projectAccess(ctx, target).enabled) throw new Error('Atlassian отключён для этого чата. Включите плагин в настройках проекта и создайте новый чат.');
}

export async function requestProjectAccess(ctx, sessionId) {
    const presets = service(ctx, 'projectPresets');
    if (!presets) return projectAccess(ctx);
    if (!sessionId || typeof sessionId !== 'string' || sessionId.length > 256) return projectAccess(ctx);
    const agent = service(ctx, 'agents')?.get(sessionId);
    if (agent) return projectAccess(ctx, agent);
    let session = service(ctx, 'sessions')?.get(sessionId);
    if (!session) {
        try { session = await service(ctx, 'sessionPersistence')?.stat(sessionId); } catch { return projectAccess(ctx); }
    }
    return session?.header?.id === sessionId ? projectAccess(ctx, session) : projectAccess(ctx);
}

/** The account transport is shared by explicit sign-in; tools belong to each agent. */
export function createScopedToolCatalog(ctx) {
    const definitions = new Map();
    const agents = new Map();
    function mount(agent) {
        if (!agent?.ctx || agents.has(agent) || !projectAccess(ctx, agent).enabled) return;
        const record = { scope: null, tools: new Map() };
        agents.set(agent, record);
        agent.ctx.plugin({ name: 'atlassian-agent-tools', inject: ['tools'], apply(scope) {
            record.scope = scope;
            for (const [name, definition] of definitions) record.tools.set(name, scope.tools.register(definition));
            scope.effect(() => () => { agents.delete(agent); record.tools.clear(); });
        } });
    }
    const onCreated = ctx.on('agent/created', ({ agent }) => mount(agent));
    const onDisposed = ctx.on('agent/disposed', ({ agent }) => agents.delete(agent));
    for (const agent of ctx.agents.list()) mount(agent);
    return {
        register(definition) {
            const original = definition.execute;
            const guarded = { ...definition, execute(args, execution) {
                requireProjectAccess(ctx, execution?.agent);
                return original(args, execution);
            } };
            definitions.set(guarded.name, guarded);
            for (const record of agents.values()) if (record.scope) record.tools.set(guarded.name, record.scope.tools.register(guarded));
            return () => {
                definitions.delete(guarded.name);
                for (const record of agents.values()) { record.tools.get(guarded.name)?.(); record.tools.delete(guarded.name); }
            };
        },
        dispose() {
            onCreated?.(); onDisposed?.();
            for (const record of agents.values()) for (const dispose of record.tools.values()) dispose?.();
            agents.clear(); definitions.clear();
        },
    };
}
