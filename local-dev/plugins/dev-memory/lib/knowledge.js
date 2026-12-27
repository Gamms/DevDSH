import { defineTool } from '@deepseek-ai/dsh-tools'
import { queryKnowledge, formatKnowledgeItem } from './knowledge-core.js'
export const name='dev-knowledge', inject=['tools']
export function apply(ctx){ctx.tools.register(defineTool({name:'project_knowledge',description:'Search saved project facts and rules by topic.',parameters:{query:{type:'string',required:true},limit:{type:'integer'}},output:{schema:{type:'json'},render:(_a,v)=>[{type:'text',text:JSON.stringify(v)}]},execute(args,exec){const cwd=exec?.agent?.session?.header?.cwd ?? process.cwd();const results=queryKnowledge(cwd,args.query,{limit:args.limit ?? 12});return {results,text:results.map(formatKnowledgeItem).join('\n\n')}}}))}
