export class HttpError extends Error {
    status;
    code;
    constructor(status, message, code) {
        super(message);
        this.status = status;
        this.code = code;
    }
}
/** Bounded object payloads; malformed input must not expose its contents. */
export async function readBody(req) {
    if (req.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json')
        throw new HttpError(415, 'content type must be application/json');
    const chunks = [];
    let size = 0;
    // Let Connection finish the HTTP response before closing an unread request.
    for await (const chunk of req.body?.values({ preventCancel: true }) ?? []) {
        size += chunk.length;
        if (size > 256 * 1024)
            throw new HttpError(413, 'body too large');
        chunks.push(chunk);
    }
    if (size === 0)
        return {};
    let parsed;
    try {
        parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    }
    catch (error) {
        if (error instanceof SyntaxError)
            throw new HttpError(400, '请求格式无效：需要有效的 JSON 对象');
        throw error;
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new HttpError(400, 'body must be a JSON object');
    return parsed;
}
