// "PR demo" check: a PR has to show it works, with embedded images or with a new or modified Playwright E2E.
// Plain JavaScript so the workflows run it with Node alone, without installing dependencies.
// CLI: reads {body, labels: string[], files: [{path, status}]} as JSON on stdin, prints the reason, exits 1 on failure.
import {pathToFileURL} from 'node:url';

export const EXEMPT_LABEL='no-demo';
const EXEMPT_DIRS=['docs/','.humanlayer/','.claude/','.github/'];
const E2E=/^tests\/(?:.+\/)?[^/]+\.e2e\.ts$/;

/** @param {string} path */
export const isDocs=path=>EXEMPT_DIRS.some(dir=>path.startsWith(dir))||path.toLowerCase().endsWith('.md');

/** Markdown `![alt](url)` or HTML `<img src>`, ignoring HTML comments (PR templates) and code. @param {string|null|undefined} body */
export function hasImage(body){
 const text=(body??'').replace(/<!--[\s\S]*?(?:-->|$)/g,'').replace(/```[\s\S]*?(?:```|$)/g,'').replace(/`[^`\n]*`/g,'');
 return /!\[[^\]\n]*\]\(\s*<?[^\s)>]+/.test(text)||/<img\b[^>]*\bsrc\s*=\s*["']?[^\s"'>]/i.test(text);
}

/**
 * @param {{body?: string|null, labels?: string[], files?: {path: string, status?: string}[]}} pr
 * @returns {{pass: boolean, reason: string}}
 */
export function evaluate({body,labels=[],files=[]}){
 if(labels.includes(EXEMPT_LABEL))return {pass:true,reason:`Exenta: tiene el label \`${EXEMPT_LABEL}\`.`};
 if(files.every(file=>isDocs(file.path)))return {pass:true,reason:'Exenta: solo cambia documentación o configuración del flujo (`docs/`, `.humanlayer/`, `.claude/`, `.github/`, `*.md`).'};
 if(hasImage(body))return {pass:true,reason:'El cuerpo de la PR tiene al menos una imagen.'};
 const e2e=files.filter(file=>E2E.test(file.path)&&file.status!=='removed').map(file=>file.path);
 if(e2e.length)return {pass:true,reason:`Agrega o modifica E2E de Playwright (${e2e.map(path=>`\`${path}\``).join(', ')}); el job "Playwright" de CI prueba que corrieron.`};
 return {pass:false,reason:'Falta la demostración: el cuerpo de la PR no tiene imágenes (`![…](…)` o `<img>`) y la PR no agrega ni modifica ningún `tests/**/*.e2e.ts`. Subí capturas al cuerpo (antes y después si cambia la UI) o un E2E que lo pruebe. Si la PR no lo necesita, el dueño puede poner el label `no-demo`.'};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 let input='';
 for await(const chunk of process.stdin)input+=chunk;
 const result=evaluate(JSON.parse(input));
 console.log(result.reason);
 process.exitCode=result.pass?0:1;
}
