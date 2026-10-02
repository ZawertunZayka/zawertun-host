import { cp, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = resolve(frontend, 'node_modules/monaco-editor/min/vs');
const target = resolve(frontend, 'public/vendor/monaco/vs');
await mkdir(dirname(target), { recursive: true });
await cp(source, target, { recursive: true, force: true });
