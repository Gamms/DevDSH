import { createRequire } from "node:module";
import { parentPort, workerData } from "node:worker_threads";
import { readFileSync } from "node:fs";
import { initSync, processPdf } from "@firecrawl/pdf-inspector-wasm";
//#region src/pdf-worker.ts
/**
* Worker-thread entry for PDF conversion. Runs `@firecrawl/pdf-inspector`'s
* WASM build, whose `processPdf` is synchronous, off the main event loop;
* the parent terminates the worker to cancel. This module is executed by
* Node directly (never bundled into the plugin entry), so it stays free of
* TypeScript-only runtime syntax and imports nothing from the plugin.
* @module @jiaoqsh/dsh-document/pdf-worker
*/
const require = createRequire(import.meta.url);
function run(request) {
	initSync({ module: readFileSync(require.resolve("@firecrawl/pdf-inspector-wasm/pdf_inspector_wasm_bg.wasm")) });
	const result = processPdf(new Uint8Array(request.bytes), {
		profile: request.profile,
		includePageMarkers: true,
		includeImages: false,
		...request.pages === void 0 ? {} : { pages: request.pages }
	});
	return {
		markdown: result.markdown ?? "",
		pdfType: result.pdfType,
		pageCount: result.pageCount,
		pagesNeedingOcr: result.pagesNeedingOcr,
		...result.title === void 0 ? {} : { title: result.title }
	};
}
if (parentPort !== null) {
	let reply;
	try {
		reply = {
			ok: true,
			result: run(workerData)
		};
	} catch (error) {
		reply = {
			ok: false,
			message: error instanceof Error ? error.message : String(error)
		};
	}
	parentPort.postMessage(reply);
}
//#endregion
export {};
