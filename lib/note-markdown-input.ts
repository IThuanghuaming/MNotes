import MarkdownIt from "markdown-it";

export const noteMarkdown = new MarkdownIt({ html: false, linkify: true });
const escapeHtml = noteMarkdown.utils.escapeHtml;
export const markdownLinkInput = /\[([^\]\r\n]+)\]\\?\((?:<(https?\\?:\/\/[^\s<>]+)>|(https?\\?:\/\/[^\s<>]+))\)$/i;

export function parseStandaloneMarkdownLink(text: string) {
  const match = markdownLinkInput.exec(text);
  if (match?.index !== 0) return;
  const href = (match[2] ?? match[3]).replace(/\\([:.])/g, "$1");
  const url = URL.parse(href);
  if (!url || url.protocol !== "http:" && url.protocol !== "https:") return;
  return { text: match[1], href };
}

noteMarkdown.inline.ruler.before("escape", "mnotes_inline", (state, silent) => {
  const source = state.src.slice(state.pos, state.posMax);
  const formula = /^\\\((.+?)\\\)/.exec(source);
  const footnote = /^\[\^([\w-]+)\]/.exec(source);
  const color = /^<(span|mark) style="(color|background-color):\s*(#[0-9a-f]{6});?">(.+?)<\/\1>/i.exec(source);
  const highlight = /^==([^=\n]+)==/.exec(source);
  const styled = /^([~^])([^\s~^]+)\1(?!\1)/.exec(source);
  const br = /^<br\s*\/?>/i.exec(source);
  const match = formula ?? footnote ?? color ?? highlight ?? styled ?? br;
  if (!match) return false;
  if (!silent) {
    const token = state.push("mnotes_inline", "", 0);
    token.meta = formula ? ["inlineMath", formula[1]] : footnote ? ["reference", footnote[1]] :
      color ? [color[1].toLowerCase() === "span" ? "foreground" : "background", color[4], color[3]] :
      highlight ? ["background", highlight[1], ""] :
      styled ? [styled[1] === "~" ? "sub" : "sup", styled[2]] : ["br", ""];
  }
  state.pos += match[0].length;
  return true;
});

noteMarkdown.renderer.rules.mnotes_inline = (tokens, index, _options, env) => {
  const [type, raw, color] = tokens[index].meta as [string, string, string?];
  const value = escapeHtml(raw);
  if (type === "inlineMath") return `<span data-type="inline-math" data-latex="${value}"></span>`;
  if (type === "reference") return `<sup data-footnote-ref="${value}">[${value}]</sup>`;
  if (type === "foreground") return `<span data-text-color="${color}">${noteMarkdown.renderInline(raw, env)}</span>`;
  if (type === "background") return `<mark${color ? ` data-color="${color}"` : ""}>${noteMarkdown.renderInline(raw, env)}</mark>`;
  return type === "br" ? "<br>" : `<${type}>${value}</${type}>`;
};

noteMarkdown.block.ruler.before("fence", "mnotes_block", (state, start, end, silent) => {
  if (state.sCount[start] - state.blkIndent >= 4) return false;
  const lineAt = (index: number) => state.src.slice(state.bMarks[index] + state.tShift[index], state.eMarks[index]);
  const line = lineAt(start).trimEnd();
  const definition = /^\[\^([\w-]+)\]:[ \t]+(.+)$/.exec(line);
  let latex = /^\$\$(.+?)\$\$$/.exec(line)?.[1];
  let next = start + 1;
  if (line === "$$") {
    while (next < end && lineAt(next).trim() !== "$$") next++;
    if (next >= end) return false;
    latex = state.getLines(start + 1, next, state.blkIndent, false).trim();
    next++;
  }
  if (!definition && !latex?.trim()) return false;
  if (silent) return true;
  const token = state.push("mnotes_block", "", 0);
  token.block = true;
  token.content = definition?.[2] ?? latex!;
  token.info = definition?.[1] ?? "";
  state.line = next;
  return true;
}, { alt: ["paragraph", "reference", "blockquote", "list"] });

noteMarkdown.renderer.rules.mnotes_block = (tokens, index, _options, env) => {
  const token = tokens[index];
  return token.info
    ? `<p data-footnote-definition="${escapeHtml(token.info)}">${noteMarkdown.renderInline(token.content, env)}</p>\n`
    : `<div data-type="block-math" data-latex="${escapeHtml(token.content)}"></div>\n`;
};

export function prepareNoteMarkdown(root: HTMLElement) {
  for (const list of root.querySelectorAll("ul")) {
    const rows = Array.from(list.children).map(row => {
      const body = row.firstElementChild?.tagName === "P" ? row.firstElementChild : row;
      const text = body.firstChild;
      return { row, text, match: text?.nodeType === 3 ? /^\s*\[([ xX])\]\s+/.exec(text.textContent ?? "") : null };
    });
    if (!rows.length || !rows.every(row => row.match)) continue;
    list.setAttribute("data-type", "taskList");
    for (const { row, text, match } of rows) {
      row.setAttribute("data-type", "taskItem");
      row.setAttribute("data-checked", String(match![1] !== " "));
      text!.textContent = text!.textContent!.slice(match![0].length);
    }
  }
  for (const image of root.querySelectorAll("img")) {
    if (!/^https?:\/\/|^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(image.getAttribute("src") ?? "")) image.remove();
  }
}

export function looksLikeNoteMarkdown(text: string) {
  return /(^|\n)[ \t]*(?:#{1,6} |>|[-*+][ \t]|\d+\.[ \t]|(?:`{3,}|~{3,})|\$\$|\|.*\|)|\\\(.+?\\\)|\[[^\]]+\]\([^)]+\)|`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|(?:^|\n)\[\^[\w-]+\]:|(?:^|\s)\*[^*\n]+\*(?=$|\s|[，。！？])|[~^][^\s~^]+[~^]/.test(text);
}
