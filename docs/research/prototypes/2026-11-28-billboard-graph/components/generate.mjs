import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {compile} from '@tailwindcss/node';
import {readFileSync, writeFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const result = await build({
  entryPoints: [resolve(here, 'registry.tsx')],
  alias: {cn: resolve(here, 'utils.js')},
  define: {'process.env.NODE_ENV': '"production"'},
  platform: 'node', format: 'cjs', bundle: true, write: false,
});
const registry = {exports: {}};
new Function('require', 'module', 'exports', result.outputFiles[0].text)(
  createRequire(import.meta.url), registry, registry.exports,
);
const markup = registry.exports.default;
const compiler = await compile(readFileSync(resolve(here, 'theme.css'), 'utf8'), {
  base: here, onDependency() {},
});
const candidates = Object.values(markup).flatMap(html =>
  Array.from(html.matchAll(/class="([^"]+)"/g), match =>
    match[1].replaceAll('&amp;', '&').replaceAll('&gt;', '>').replaceAll('&lt;', '<').replaceAll('&#x27;', "'").split(/\s+/)
  ).flat()
);
writeFileSync(resolve(here, 'registry.json'), JSON.stringify(markup, null, 2) + '\n');
writeFileSync(resolve(here, 'utilities.css'), compiler.build(candidates));

