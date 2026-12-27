import z from '@deepseek-ai/schemastery';
export const Config = z.object({
    serverName: z.string().default('atlassian'),
    url: z.string().default('https://mcp.atlassian.com/v2/mcp?tools=all'),
    redirectPort: z.number().step(1).min(0).max(65535).default(3334),
    toolCallTimeoutMs: z.number().step(1).min(1).default(60000),
    expectedSite: z.string().default(''),
    authorizationTimeoutMs: z.number().step(1).min(1000).default(300000),
    autoOpenBrowser: z.boolean().default(true),
    // Deliberately not `.default({})`: schemastery's object default needs every
    // key, and the per-field defaults below already make an omitted `board:`
    // block resolve to the full shape.
    board: z.object({
        jql: z.string().default(''),
        limit: z.number().step(1).min(1).max(100).default(50),
        timeoutMs: z.number().step(1).min(1000).default(90000),
        promptTemplate: z.string().default(''),
    }),
});
