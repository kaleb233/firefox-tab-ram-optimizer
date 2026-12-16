// about:-Seiten in den Texten der Einstellungen als Kopier-Links.
// Firefox lässt Addons Seiten wie about:addons oder about:processes weder öffnen noch verlinken: Sie sind nicht
// für fremde Inhalte freigegeben, tabs.create meldet „Illegal URL“ und ein <a href> bleibt ohne Wirkung.
// Ein Klick kopiert deshalb die Adresse zum Einfügen in die Adresszeile.

const ABOUT_PAGE = /\babout:[a-z]+/g;

// Zerlegt einen Text an Erwähnungen von about:-Seiten:
// 'Siehe about:processes.' → [{ text: 'Siehe ' }, { page: 'about:processes' }, { text: '.' }]
export function splitAboutPages(text) {
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(ABOUT_PAGE)) {
    if (match.index > last) parts.push({ text: text.slice(last, match.index) });
    parts.push({ page: match[0] });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

// Ersetzt in root jede Erwähnung durch makeLink(page) – nicht in Knöpfen, Code und Eingabefeldern.
export function linkAboutPages(root, makeLink) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const found = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement.closest('button, pre, select, textarea')) continue;
    if (splitAboutPages(node.data).some((part) => part.page)) found.push(node);
  }
  for (const node of found) {
    node.replaceWith(...splitAboutPages(node.data).map((part) => (part.page ? makeLink(part.page) : part.text)));
  }
}
