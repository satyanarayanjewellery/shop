// Compile, but never execute, the classic scripts shipped by the two PWAs.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Script } from 'node:vm';

function parseJson(source, location) {
  try {
    JSON.parse(source);
  } catch (error) {
    throw new SyntaxError(`${location}: ${error.message}`);
  }
}

export function checkHtml(html, filename) {
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)(<\/script\s*>|$)/gi)) {
    const [, attributes, source, closingTag] = match;
    const start = match.index + match[0].indexOf('>') + 1;
    const lineOffset = html.slice(0, start).split('\n').length - 1;
    if (!closingTag) throw new SyntaxError(`${filename}:${lineOffset + 1}: missing </script>`);
    if (/\ssrc\s*=/i.test(attributes)) continue; // classic script files are checked below, one by one.
    if (/\bapplication\/(?:ld\+)?json\b/i.test(attributes)) {
      parseJson(source, `${filename}:${lineOffset + 1} (JSON script)`);
    } else {
      new Script(source, { filename, lineOffset });
    }
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  for (const file of ['index.html', 'admin/index.html', 'legal.html', 'offline.html', '404.html']) checkHtml(read(file), file);
  for (const file of ['shop-config.js', 'app.js', 'customer-theme.js', 'easter-eggs.js', 'seasonal-garnish.js', 'legal.js', 'offline.js', 'sw.js', 'admin/app.js', 'admin/boot.js', 'admin/sw.js']) new Script(read(file), { filename: file });
  for (const file of ['manifest.webmanifest', 'admin/manifest.webmanifest', 'catalog/products.json', 'catalog/statutory-rates.json', 'data/chart-history-2000.json', 'data/chart-history-hourly.json']) {
    parseJson(read(file), file);
  }
  console.log('Syntax OK: customer and admin scripts, service workers, manifests and catalog JSON.');
}
