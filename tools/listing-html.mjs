// Macht aus store/listing.md die Seite store/listing.html: jedes Feld mit „Kopieren“-Knopf, ohne Markdown-Betrachter.
// Kopierbar sind: Codeblöcke (Beschreibung, Notiz), Zitate (Zusammenfassung), „- **Sprache:** Text“-Zeilen,
// in Tabellen der Wert in `…` und ganze Zellen der Spalten „Bildunterschrift …“.
// Aufruf: node tools/listing-html.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'store', 'listing.md');
const target = path.join(root, 'store', 'listing.html');

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const inline = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
const plain = (s) => s.replace(/`([^`]+)`/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1');
// Ohne Wert kopiert der Knopf den Text des Kastens, in dem er steht
const copyButton = (value) => `<button class="copy" type="button"${value === undefined ? '' : ` data-copy="${esc(value)}"`}>Kopieren</button>`;

const lines = fs.readFileSync(source, 'utf8').replace(/\r\n/g, '\n').split('\n');
const out = [];
for (let i = 0; i < lines.length;) {
  const line = lines[i];
  if (line.startsWith('```')) {
    const body = [];
    for (i++; i < lines.length && !lines[i].startsWith('```'); i++) body.push(lines[i]);
    i++;
    out.push(`<div class="box"><pre>${esc(body.join('\n'))}</pre>${copyButton()}</div>`);
  } else if (line.startsWith('|')) {
    const rows = [];
    for (; i < lines.length && lines[i].startsWith('|'); i++) rows.push(lines[i]);
    const cells = (row) => row.slice(1, -1).split('|').map((cell) => cell.trim());
    const head = cells(rows[0]);
    const wholeCell = head.map((title) => title.startsWith('Bildunterschrift'));
    const body = rows.slice(2).map(cells).map((row) => `<tr>${row.map((cell, k) => {
      const code = /`([^`]+)`/.exec(cell);
      const value = k === 0 ? undefined : wholeCell[k] ? plain(cell) : code ? code[1] : undefined;
      return `<td>${inline(cell)}${value === undefined ? '' : ` ${copyButton(value)}`}</td>`;
    }).join('')}</tr>`);
    out.push(`<table><thead><tr>${head.map((title) => `<th>${inline(title)}</th>`).join('')}</tr></thead><tbody>${body.join('')}</tbody></table>`);
  } else if (line.startsWith('> ')) {
    out.push(`<div class="box"><blockquote>${inline(line.slice(2))}</blockquote>${copyButton(plain(line.slice(2)))}</div>`);
    i++;
  } else if (/^- \*\*[^*]+:\*\* /.test(line)) {
    const [, label, text] = /^- \*\*([^*]+):\*\* (.*)$/.exec(line);
    out.push(`<p class="item"><strong>${esc(label)}:</strong> ${inline(text)} ${copyButton(plain(text))}</p>`);
    i++;
  } else if (/^#{1,3} /.test(line)) {
    const [, marks, text] = /^(#{1,3}) (.*)$/.exec(line);
    out.push(`<h${marks.length}>${inline(text)}</h${marks.length}>`);
    i++;
  } else if (line.trim()) {
    const para = [];
    for (; i < lines.length && lines[i].trim() && !/^(```|\||> |- \*\*|#)/.test(lines[i]); i++) para.push(lines[i]);
    out.push(`<p>${inline(para.join(' '))}</p>`);
  } else {
    i++;
  }
}

const html = `<!doctype html>
<html lang="de"><head><meta charset="utf-8"><title>Shop-Angaben – RAM Optimizer</title>
<style>
  :root { color-scheme: light dark; --line: #d7d7de; --soft: #f3f3f6; --accent: #0061e0; }
  @media (prefers-color-scheme: dark) { :root { --line: #3a3944; --soft: #2b2a33; --accent: #73a7f3; } }
  body { max-width: 900px; margin: 24px auto 64px; padding: 0 20px; font: 15px/1.5 "Segoe UI", system-ui, sans-serif; }
  h1 { font-size: 24px; } h2 { margin-top: 36px; font-size: 19px; border-bottom: 1px solid var(--line); padding-bottom: 4px; }
  h3 { margin-top: 20px; font-size: 16px; }
  table { border-collapse: collapse; width: 100%; } th, td { border: 1px solid var(--line); padding: 6px 10px; text-align: left; vertical-align: top; }
  th { background: var(--soft); }
  code { background: var(--soft); padding: 1px 5px; border-radius: 4px; font-size: 14px; }
  .box { position: relative; margin: 8px 0 16px; }
  pre, blockquote { margin: 0; padding: 12px 14px; padding-right: 110px; background: var(--soft); border-radius: 8px; white-space: pre-wrap; font: inherit; }
  .box > .copy { position: absolute; top: 8px; right: 8px; }
  button.copy { padding: 3px 12px; border: 1px solid var(--accent); border-radius: 6px; background: transparent; color: var(--accent); font: inherit; font-size: 13px; cursor: pointer; }
  button.copy.done { background: var(--accent); color: #fff; }
</style></head><body>
${out.join('\n')}
<script>
document.addEventListener('click', async (event) => {
  const button = event.target.closest('button.copy');
  if (!button) return;
  const value = button.dataset.copy ?? button.parentElement.querySelector('pre, blockquote').textContent;
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    const area = Object.assign(document.createElement('textarea'), { value });
    document.body.append(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }
  button.textContent = 'Kopiert ✓';
  button.classList.add('done');
  setTimeout(() => { button.textContent = 'Kopieren'; button.classList.remove('done'); }, 1500);
});
</script>
</body></html>
`;
fs.writeFileSync(target, html);
console.log(`geschrieben: ${path.relative(root, target)} (${out.length} Blöcke)`);
