import { featuresFor } from './project-presets.js'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { routeConverters, anydocConverter, pdfInspectorConverter, formatOf } from '@jiaoqsh/dsh-document'
import { createDocumentLibrary, parseDocsCommand, documentNote } from './docs-library.js'
import { resolveDshHome, sessionProjectRoot } from './project-presets.js'

export const name = 'dev-document-library'
export const inject = ['tools', 'commands', 'systemPrompt']
export function apply(ctx, config = {}) {
  const convert = routeConverters([pdfInspectorConverter({ profile: 'fidelity' }), anydocConverter()])
  const library = createDocumentLibrary({ stateRoot: config.stateRoot || resolveDshHome(), converterId: 'dsh-document-0.1.3', rgPath: config.rgPath || 'rg',
    async converter({ path, bytes, signal }) {
      const result = await convert(formatOf(path)).convert({ bytes, format: formatOf(path), signal })
      if (result.pdf) {
        // Stock OCR heuristics can flag a sparse page which already has text.
        // Page markers identify pages actually absent from the returned text.
        const textPages = new Set([...result.markdown.matchAll(/<!-- Page (\d+) -->([\s\S]*?)(?=<!-- Page \d+ -->|$)/gu)].filter(match => match[2].trim()).map(match => Number(match[1])))
        result.pdf.pagesWithoutText = Array.from({ length: result.pdf.pageCount }, (_, index) => index + 1).filter(page => !textPages.has(page))
      }
      return result
    } })
  const options = exec => { const cwd = sessionProjectRoot(exec.agent); if (!cwd) throw new Error('Выберите проект.'); return { cwd, signal: exec.signal } }
  ctx.systemPrompt.section({ name: 'dev:document-library', order: 101, text: context => !featuresFor(context?.agent ?? context?.scope).enhancements ? '' : 'PDF/DOCX/XLSX из запроса или вложения внутри проекта можно прочитать через project_docs read; для других Office-форматов готовый read_document. Каталог документации добавляется /docs add <папка>, затем project_docs search/read. ' + documentNote })
  ctx.tools.register(defineTool({ name: 'project_docs', description: 'Документы проекта: add — каталог PDF/DOCX/XLSX в SHA-256 кеш состояния; show — список и устаревшие; search — буквальный поиск; read — до 100 строк. ' + documentNote,
    parameters: { action: { type: 'string', required: true, enum: ['add','show','search','read'] }, path: { type: 'string' }, query: { type: 'string' }, offset: { type: 'integer', description: 'Первая строка, от 1.' }, limit: { type: 'integer', description: 'До 100 строк.' } },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }] },
    execute: (args, exec) => library.execute(args, options(exec)),
  }))
  ctx.commands.register({ name: 'docs', description: 'Документы проекта: add <папка> | show | search <текст> | read <путь>', input: { hint: 'add <папка> | show | search <текст> | read <путь>' }, recordInput: true,
    async handler(inv) { try { return { kind: 'success', text: JSON.stringify(await library.execute(parseDocsCommand(inv.rawInput), options(inv)), null, 2) } } catch (error) { return { kind: 'error', text: error.message } } },
  })
}
