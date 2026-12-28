// 测试环境：用 jsdom 提供 DOMParser / document
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://appassets.androidplatform.net/' });

if (!globalThis.DOMParser) globalThis.DOMParser = dom.window.DOMParser;
if (!globalThis.document) globalThis.document = dom.window.document;
if (!globalThis.Node) globalThis.Node = dom.window.Node;

export const rootDir = join(here, '..');

export function readFixture(rel) {
  return readFileSync(join(rootDir, rel), 'utf8');
}
