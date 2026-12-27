import Schema from "@deepseek-ai/schemastery";
import { formatFromPath, toMarkdownBytes } from "@firecrawl/anydoc";
import { Worker } from "node:worker_threads";
import { defineTool } from "@deepseek-ai/dsh-tools";
//#region src/converter.ts
/**
* Document-to-Markdown conversion behind one small interface, plus the
* format router the tool uses. Engines: `@firecrawl/anydoc` for every
* office format (local Rust napi) and `@firecrawl/pdf-inspector` (WASM in a
* worker thread) for PDF, where page selection and scanned-page facts matter.
* @module @jiaoqsh/dsh-document/converter
*/
/** Formats the engines convert; the value doubles as the model-visible `format` field. */
const DOCUMENT_FORMATS = [
	"doc",
	"docx",
	"odt",
	"pdf",
	"ppt",
	"pptx",
	"rtf",
	"epub",
	"xlsx",
	"ods",
	"odp",
	"csv"
];
/** File extensions (lowercase, no dot) that map to a {@link DocumentFormat}. */
const DOCUMENT_EXTENSIONS = [
	"pdf",
	"doc",
	"docm",
	"docx",
	"ppt",
	"pps",
	"pot",
	"pptx",
	"pptm",
	"ppsx",
	"ppsm",
	"xls",
	"xlsx",
	"xlsm",
	"xlsb",
	"odt",
	"ods",
	"odp",
	"rtf",
	"epub",
	"csv"
];
/** A conversion failure with a stable code for callers and a model-readable message. */
var DocumentConversionError = class extends Error {
	code;
	constructor(message, code) {
		super(message);
		this.name = "DocumentConversionError";
		this.code = code;
	}
};
const FORMAT_SET = new Set(DOCUMENT_FORMATS);
const ANYDOC_CODES = /* @__PURE__ */ new Set([
	"unsupported",
	"malformed",
	"encrypted",
	"resourceLimit",
	"missingPart",
	"io"
]);
/**
* Map a file path to its document format by extension, case-insensitively.
* @param path - any path; only the extension is inspected.
* @returns the format, or `undefined` for an extension no engine handles.
*/
function formatOf(path) {
	const format = formatFromPath(path);
	return format !== null && FORMAT_SET.has(format) ? format : void 0;
}
/**
* Pick the engine for a format: the first converter that lists it.
* @param converters - engines in priority order.
* @returns a lookup that throws for a format no engine lists.
*/
function routeConverters(converters) {
	return (format) => {
		const converter = converters.find((candidate) => candidate.formats.includes(format));
		if (converter === void 0) throw new Error(`document-tools: no engine converts ${format}`);
		return converter;
	};
}
function anydocError(error) {
	const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
	return new DocumentConversionError(error instanceof Error ? error.message : String(error), ANYDOC_CODES.has(code) ? code : "unknown");
}
/**
* The anydoc engine: pure local conversion on the libuv thread pool. It lists
* every format, so it is the last-resort engine behind any specialized one.
* @returns the converter.
*/
function anydocConverter() {
	return {
		name: "anydoc",
		formats: DOCUMENT_FORMATS,
		async convert({ bytes, format, signal }) {
			signal.throwIfAborted();
			let markdown;
			try {
				markdown = await toMarkdownBytes(bytes, format);
			} catch (error) {
				throw anydocError(error);
			}
			if (markdown.trim().length === 0) throw new DocumentConversionError("the document contains no extractable text", "empty");
			return { markdown };
		}
	};
}
//#endregion
//#region src/pdf-inspector.ts
/**
* The pdf-inspector engine: PDF → Markdown with page selection, page markers,
* and scanned-page facts. Each conversion runs in a fresh worker thread so a
* large document never blocks the harness event loop, and cancellation
* terminates the worker.
* @module @jiaoqsh/dsh-document/pdf-inspector
*/
const KIND = {
	TextBased: "text",
	Scanned: "scanned",
	ImageBased: "image",
	Mixed: "mixed"
};
const WORKER_IS_SOURCE = import.meta.url.endsWith(".ts");
const WORKER_URL = new URL(WORKER_IS_SOURCE ? "pdf-worker.ts" : "pdf-worker.js", import.meta.url);
const WORKER_EXEC_ARGV = WORKER_IS_SOURCE ? [
	...process.execArgv,
	"--experimental-strip-types",
	"--no-warnings"
] : void 0;
/** Classify an engine failure message; the engine reports plain strings, not codes. */
function engineError(message) {
	const text = message.replace(/^process PDF: /u, "");
	const lower = text.toLowerCase();
	if (lower.includes("not a pdf") || lower.includes("malformed") || lower.includes("invalid")) return new DocumentConversionError(text, "malformed");
	if (lower.includes("encrypt") || lower.includes("password")) return new DocumentConversionError(text, "encrypted");
	return new DocumentConversionError(text, "unknown");
}
/**
* Run one conversion in a worker and settle with its reply.
* @param request - bytes, pages, and profile for the worker.
* @param signal - terminates the worker when it fires.
* @returns the worker's facts and Markdown.
*/
function runPdfWorker(request, signal) {
	return new Promise((resolve, reject) => {
		const worker = new Worker(WORKER_URL, {
			workerData: request,
			...WORKER_EXEC_ARGV === void 0 ? {} : { execArgv: WORKER_EXEC_ARGV }
		});
		let settled = false;
		const settle = (outcome) => {
			if (settled) return;
			settled = true;
			signal.removeEventListener("abort", onAbort);
			worker.terminate();
			outcome();
		};
		const onAbort = () => settle(() => reject(new DocumentConversionError("the conversion was cancelled", "aborted")));
		signal.addEventListener("abort", onAbort, { once: true });
		worker.once("message", (reply) => settle(() => {
			if (reply.ok) resolve(reply.result);
			else reject(engineError(reply.message));
		}));
		worker.once("error", (error) => settle(() => reject(new DocumentConversionError(error.message, "unknown"))));
		worker.once("exit", (code) => settle(() => reject(new DocumentConversionError(`the PDF worker exited with code ${code} before replying`, "unknown"))));
	});
}
function formatPages(pages) {
	const sorted = [...pages].sort((a, b) => a - b);
	const parts = [];
	for (let i = 0; i < sorted.length;) {
		let j = i;
		while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j += 1;
		parts.push(j === i ? `${sorted[i]}` : `${sorted[i]}-${sorted[j]}`);
		i = j + 1;
	}
	return parts.join(", ");
}
/**
* Build the PDF engine.
* @param options - deployment choices.
* @returns a converter that handles only `pdf`.
*/
function pdfInspectorConverter(options) {
	return {
		name: "pdf-inspector",
		formats: ["pdf"],
		async convert({ bytes, pages, signal }) {
			if (signal.aborted) throw new DocumentConversionError("the conversion was cancelled", "aborted");
			const raw = await runPdfWorker({
				bytes,
				profile: options.profile,
				...pages === void 0 ? {} : { pages: [...pages] }
			}, signal);
			if (pages !== void 0) {
				const beyond = pages.filter((page) => page > raw.pageCount);
				if (beyond.length > 0) throw new DocumentConversionError(`the document has ${raw.pageCount} page${raw.pageCount === 1 ? "" : "s"}; requested page${beyond.length === 1 ? "" : "s"} ${formatPages(beyond)} ${beyond.length === 1 ? "does" : "do"} not exist`, "pageRange");
			}
			const kind = KIND[raw.pdfType];
			if (raw.markdown.trim().length === 0) {
				const plural = pages === void 0 ? raw.pageCount !== 1 : pages.length !== 1;
				const scope = pages === void 0 ? `all ${raw.pageCount} page${plural ? "s" : ""}` : `the requested page${plural ? "s" : ""} (${formatPages(pages)})`;
				const verb = plural ? "contain" : "contains";
				if (kind === "scanned" || kind === "image") throw new DocumentConversionError(`${scope} ${verb} no extractable text: this is ${kind === "image" ? "an image-only" : "a scanned"} PDF and needs OCR`, "scanned");
				if (raw.pagesNeedingOcr.length > 0) throw new DocumentConversionError(`${scope} ${verb} no extractable text (pages needing OCR: ${formatPages(raw.pagesNeedingOcr)})`, "scanned");
				throw new DocumentConversionError("the document contains no extractable text", "empty");
			}
			return {
				markdown: raw.markdown,
				pdf: {
					pageCount: raw.pageCount,
					kind,
					pagesNeedingOcr: raw.pagesNeedingOcr,
					...pages === void 0 ? {} : { pages: [...pages] },
					...raw.title === void 0 ? {} : { title: raw.title }
				}
			};
		}
	};
}
//#endregion
//#region src/pages.ts
/**
* The `pages` argument grammar: comma-separated 1-based page numbers and
* inclusive ranges, e.g. `"1-3,7,10-12"`.
* @module @jiaoqsh/dsh-document/pages
*/
const TOKEN = /^(\d+)(?:-(\d+))?$/;
/**
* Parse a page selection into a sorted, de-duplicated list.
* @param spec - the model-supplied text.
* @param maxPages - the largest number of distinct pages one call may select.
* @returns ascending 1-based page numbers.
* @throws Error naming the offending token, or the count when it exceeds `maxPages`.
*/
function parsePages(spec, maxPages) {
	const pages = /* @__PURE__ */ new Set();
	for (const rawToken of spec.split(",")) {
		const token = rawToken.trim();
		const match = TOKEN.exec(token);
		if (match === null) throw new Error(`pages must be comma-separated page numbers or ranges like "1-3,7", got "${token}"`);
		const first = Number(match[1]);
		const last = match[2] === void 0 ? first : Number(match[2]);
		if (first < 1 || last < first) throw new Error(`pages contains an invalid range "${token}"`);
		if (last - first + 1 > maxPages || pages.size + (last - first + 1) > maxPages) throw new Error(`pages selects more than ${maxPages} pages`);
		for (let page = first; page <= last; page += 1) pages.add(page);
	}
	if (pages.size === 0) throw new Error("pages must select at least one page");
	return [...pages].sort((a, b) => a - b);
}
//#endregion
//#region src/window.ts
const TRUNCATION_MARKER = "… [line truncated]";
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: false });
/**
* Split converted text into lines: a trailing newline does not open an empty
* final line, and empty text has zero lines.
* @param text - the converted document.
* @returns lines without their terminators; CRLF is normalized.
*/
function splitLines(text) {
	if (text.length === 0) return [];
	return (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n").map((line) => line.endsWith("\r") ? line.slice(0, -1) : line);
}
/** Cut a string to at most `maxBytes` UTF-8 bytes on a character boundary. */
function cutToBytes(text, maxBytes) {
	const bytes = encoder.encode(text);
	if (bytes.byteLength <= maxBytes) return text;
	let end = maxBytes;
	while (end > 0 && (bytes[end] & 192) === 128) end -= 1;
	return decoder.decode(bytes.subarray(0, end));
}
/**
* Select one window of lines under every bound.
* @param text - the converted document.
* @param request - paging and bounds; callers validate that all are positive integers.
* @returns the window; a first line larger than `maxBytes` is cut rather than dropped so
*   the caller always makes progress.
*/
function windowLines(text, request) {
	const all = splitLines(text);
	const lines = [];
	let bytes = 0;
	let truncatedByBytes = false;
	const last = Math.min(all.length, request.offset - 1 + request.limit);
	for (let index = request.offset - 1; index < last; index += 1) {
		let line = all[index];
		if (line.length > request.maxLineLength) line = `${line.slice(0, request.maxLineLength)}${TRUNCATION_MARKER}`;
		let size = encoder.encode(line).byteLength;
		if (bytes + size > request.maxBytes) {
			if (lines.length > 0) {
				truncatedByBytes = true;
				break;
			}
			line = cutToBytes(line, request.maxBytes);
			size = encoder.encode(line).byteLength;
			truncatedByBytes = true;
		}
		lines.push({
			number: index + 1,
			text: line
		});
		bytes += size;
	}
	return {
		lines,
		totalLines: all.length,
		truncatedByBytes
	};
}
//#endregion
//#region src/tool.ts
const EXTENSION_LIST = DOCUMENT_EXTENSIONS.map((ext) => `.${ext}`).join(", ");
const PDF_KINDS = [
	"text",
	"scanned",
	"image",
	"mixed"
];
function parsePositiveInteger(value, name) {
	if (!Number.isFinite(value) || !Number.isInteger(value) || value < 1) throw new Error(`${name} must be a positive integer`);
	return value;
}
/**
* Validate the constraints the schema DSL does not express.
* @param args - schema-validated raw arguments.
* @param caps - the deployment line cap and PDF page cap.
* @returns validated input with `offset` defaulted to 1 and `limit` to the cap.
*/
function parseReadArgs(args, caps) {
	if (args.file_path.trim().length === 0) throw new Error("file_path must be a non-empty string");
	const offset = args.offset === void 0 ? 1 : parsePositiveInteger(args.offset, "offset");
	const limit = args.limit === void 0 ? caps.readLimit : parsePositiveInteger(args.limit, "limit");
	if (limit > caps.readLimit) throw new Error(`limit must be less than or equal to ${caps.readLimit}`);
	const pages = args.pages === void 0 ? void 0 : parsePages(args.pages, caps.pdfMaxPages);
	return {
		filePath: args.file_path,
		offset,
		limit,
		...pages === void 0 ? {} : { pages }
	};
}
const KIND_LABEL = {
	text: "text-based",
	scanned: "scanned",
	image: "image-only",
	mixed: "mixed text and scanned pages"
};
/**
* Model-facing text for one outcome: an envelope naming the path and format,
* PDF facts when present, numbered lines, and a footer that says how to
* continue.
* @param outcome - the canonical value.
* @returns the rendered text.
*/
function formatReadOutput(outcome) {
	const endLine = outcome.lines.at(-1)?.number ?? Math.max(0, outcome.offset - 1);
	let footer;
	if (outcome.truncatedByBytes) footer = `(Output capped. Showing lines ${outcome.offset}-${endLine}. Use offset=${endLine + 1} to continue.)`;
	else if (endLine < outcome.totalLines) footer = `(Showing lines ${outcome.offset}-${endLine} of ${outcome.totalLines}. Use offset=${endLine + 1} to continue.)`;
	else footer = `(End of document - total ${outcome.totalLines} lines)`;
	const body = outcome.lines.length > 0 ? `${outcome.lines.map((line) => `${line.number}: ${line.text}`).join("\n")}\n\n${footer}` : footer;
	const head = [`<path>${outcome.path}</path>`, `<format>${outcome.format}</format>`];
	if (outcome.pdf !== void 0) {
		const { pageCount, kind, pages, pagesNeedingOcr, title } = outcome.pdf;
		const shown = pages === void 0 ? "all pages" : `showing page${pages.length === 1 ? "" : "s"} ${formatPages(pages)}`;
		head.push(`<pdf>${pageCount} page${pageCount === 1 ? "" : "s"}, ${KIND_LABEL[kind]}; ${shown}${title === void 0 ? "" : `; title: ${title}`}</pdf>`);
		if (pagesNeedingOcr.length > 0) head.push(`<warning>Page${pagesNeedingOcr.length === 1 ? "" : "s"} ${formatPages(pagesNeedingOcr)} contain${pagesNeedingOcr.length === 1 ? "s" : ""} no extractable text (scanned or image content); ${pagesNeedingOcr.length === 1 ? "its" : "their"} content is missing below and would need OCR.</warning>`);
	}
	return `${head.join("\n")}\n<content>\n${body}\n</content>`;
}
/** Model-facing message for one conversion failure. */
function describeFailure(displayPath, error) {
	switch (error.code) {
		case "encrypted": return `cannot read "${displayPath}": the document is encrypted; supply a decrypted copy`;
		case "unsupported": return `cannot read "${displayPath}": ${error.message}`;
		case "empty": return `cannot read "${displayPath}": ${error.message}`;
		case "scanned": return `cannot read "${displayPath}": ${error.message}, which this tool does not perform`;
		case "pageRange": return `cannot read "${displayPath}": ${error.message}`;
		case "malformed":
		case "missingPart": return `cannot read "${displayPath}": the file is damaged or incomplete (${error.message})`;
		case "resourceLimit": return `cannot read "${displayPath}": the document exceeds the converter's internal safety limits (${error.message})`;
		case "aborted": return `cannot read "${displayPath}": ${error.message}`;
		case "io":
		case "unknown": return `cannot read "${displayPath}": ${error.message}`;
	}
}
/**
* Register the `read_document` tool and its system-prompt guidance.
* @param ctx - the plugin context; registrations are effects scoped to it.
* @param converterFor - the format router over the mounted engines.
* @param caps - resolved deployment bounds.
*/
function applyReadDocumentTool(ctx, converterFor, caps) {
	ctx.systemPrompt.section({
		name: "tool:read_document",
		order: 100,
		text: `Use the read_document tool — not read or shell commands — to inspect PDF, Word, PowerPoint, Excel, OpenDocument, RTF, EPUB, and CSV files. It returns the document converted to line-numbered Markdown; use offset and limit to continue reading long documents. For a PDF, pass pages (for example "1-3,7") to read only those pages; page markers like <!-- Page 4 --> show where each page starts.`
	});
	ctx.tools.register(defineTool({
		name: "read_document",
		description: `Read a document file as Markdown: PDF, Word, PowerPoint, Excel, OpenDocument, RTF, EPUB, and CSV files are converted to line-numbered Markdown text. Supported: ${EXTENSION_LIST}. Returns text only and writes no files. PDFs report page count, whether pages are scanned, and accept a pages selection; scanned or image-only pages are not OCRed. For plain text or source files use read; for images use read_image.`,
		parameters: {
			file_path: {
				type: "string",
				required: true,
				description: "Path to the document, resolved by the filesystem backend; relative paths resolve against the session workspace."
			},
			offset: {
				type: "number",
				description: "1-based first line of the converted Markdown to return. Defaults to 1."
			},
			limit: {
				type: "number",
				description: `Maximum number of lines to return. Defaults to ${caps.readLimit}.`
			},
			pages: {
				type: "string",
				description: `PDF only: 1-based pages to convert, as numbers and ranges like "1-3,7" (at most ${caps.pdfMaxPages} pages). Defaults to every page.`
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					path: {
						type: "string",
						required: true
					},
					format: {
						type: "string",
						enum: [...DOCUMENT_FORMATS],
						required: true
					},
					offset: {
						type: "integer",
						required: true
					},
					lines: {
						type: "array",
						required: true,
						items: {
							type: "object",
							additionalProperties: false,
							properties: {
								number: {
									type: "integer",
									required: true
								},
								text: {
									type: "string",
									required: true
								}
							}
						}
					},
					totalLines: {
						type: "integer",
						required: true
					},
					truncatedByBytes: {
						type: "boolean",
						required: true
					},
					pdf: {
						type: "object",
						additionalProperties: false,
						properties: {
							pageCount: {
								type: "integer",
								required: true
							},
							kind: {
								type: "string",
								enum: [...PDF_KINDS],
								required: true
							},
							pagesNeedingOcr: {
								type: "array",
								required: true,
								items: { type: "integer" }
							},
							pages: {
								type: "array",
								items: { type: "integer" }
							},
							title: { type: "string" }
						}
					}
				}
			},
			render: (_args, value) => [{
				type: "text",
				text: formatReadOutput(value)
			}]
		},
		isConcurrencySafe: () => true,
		async execute(args, exec) {
			const input = parseReadArgs(args, caps);
			const format = formatOf(input.filePath);
			if (format === void 0) throw new Error(`cannot read "${input.filePath}": unsupported extension. Supported: ${EXTENSION_LIST}. For plain text or source files use the read tool.`);
			if (input.pages !== void 0 && format !== "pdf") throw new Error(`pages applies to PDF files only; "${input.filePath}" is ${format}`);
			const cwd = exec.agent?.session.header.cwd;
			const target = await ctx.fs.resolve(input.filePath, {
				...cwd === void 0 ? {} : { cwd },
				signal: exec.signal
			});
			const info = await ctx.fs.stat(target, exec.signal);
			if (info === void 0) throw new Error(`cannot read "${target.displayPath}": not found`);
			if (info.type !== "file") throw new Error(`cannot read "${target.displayPath}": not a regular file`);
			const bytes = await ctx.fs.readBytes(target, exec.signal, caps.maxInputBytes);
			let converted;
			try {
				converted = await converterFor(format).convert({
					bytes,
					format,
					signal: exec.signal,
					...input.pages === void 0 ? {} : { pages: input.pages }
				});
			} catch (error) {
				if (error instanceof DocumentConversionError) throw new Error(describeFailure(target.displayPath, error));
				throw error;
			}
			const window = windowLines(converted.markdown, {
				offset: input.offset,
				limit: input.limit,
				maxLineLength: caps.maxLineLength,
				maxBytes: caps.maxOutputBytes
			});
			return {
				path: target.displayPath,
				format,
				offset: input.offset,
				lines: window.lines,
				totalLines: window.totalLines,
				truncatedByBytes: window.truncatedByBytes,
				...converted.pdf === void 0 ? {} : { pdf: converted.pdf }
			};
		},
		presentCall(args) {
			const { offset, limit, pages } = args;
			const window = pages !== void 0 && pages.length > 0 ? ` (pages ${pages})` : limit !== void 0 && limit > 0 ? ` (lines ${offset ?? 1} - ${(offset ?? 1) + limit - 1})` : offset !== void 0 ? ` (from line ${offset})` : "";
			return {
				card: "generic",
				title: `Read ${args.file_path} as Markdown${window}`,
				kind: "read",
				locations: [{ path: args.file_path }]
			};
		}
	}));
}
//#endregion
//#region src/index.ts
const name = "document-tools";
const inject = [
	"tools",
	"fs",
	"systemPrompt"
];
/** Default inclusive byte cap on a source document. */
const DEFAULT_MAX_INPUT_BYTES = 52428800;
/** Default and maximum lines per call. */
const DEFAULT_READ_LIMIT = 2e3;
/** Default per-line character cap. */
const DEFAULT_MAX_LINE_LENGTH = 2e3;
/** Default byte cap on returned line text per call. */
const DEFAULT_MAX_OUTPUT_BYTES = 51200;
/** Default cap on distinct pages one PDF `pages` selection may name. */
const DEFAULT_PDF_MAX_PAGES = 100;
const Config = Schema.object({
	maxInputBytes: Schema.number().default(DEFAULT_MAX_INPUT_BYTES),
	readLimit: Schema.number().default(DEFAULT_READ_LIMIT),
	maxLineLength: Schema.number().default(DEFAULT_MAX_LINE_LENGTH),
	maxOutputBytes: Schema.number().default(DEFAULT_MAX_OUTPUT_BYTES),
	pdfMaxPages: Schema.number().default(100),
	pdfProfile: Schema.union(["fidelity", "compact"]).default("fidelity")
});
function assertPositiveInteger(name, value) {
	if (!Number.isInteger(value) || value < 1) throw new Error(`document-tools: ${name} must be a positive integer`);
}
/**
* Register `read_document` over the anydoc and pdf-inspector engines.
* @param ctx - context carrying the tool registry, filesystem seam, and system-prompt registry.
* @param rawConfig - schema-validated bounds after defaulting.
*/
function apply(ctx, rawConfig) {
	const config = rawConfig;
	assertPositiveInteger("maxInputBytes", config.maxInputBytes);
	assertPositiveInteger("readLimit", config.readLimit);
	assertPositiveInteger("maxLineLength", config.maxLineLength);
	assertPositiveInteger("maxOutputBytes", config.maxOutputBytes);
	assertPositiveInteger("pdfMaxPages", config.pdfMaxPages);
	applyReadDocumentTool(ctx, routeConverters([pdfInspectorConverter({ profile: config.pdfProfile }), anydocConverter()]), {
		maxInputBytes: config.maxInputBytes,
		readLimit: config.readLimit,
		maxLineLength: config.maxLineLength,
		maxOutputBytes: config.maxOutputBytes,
		pdfMaxPages: config.pdfMaxPages
	});
}
//#endregion
export { Config, DEFAULT_MAX_INPUT_BYTES, DEFAULT_MAX_LINE_LENGTH, DEFAULT_MAX_OUTPUT_BYTES, DEFAULT_PDF_MAX_PAGES, DEFAULT_READ_LIMIT, DOCUMENT_EXTENSIONS, DOCUMENT_FORMATS, DocumentConversionError, anydocConverter, apply, formatOf, inject, name, pdfInspectorConverter, routeConverters };
