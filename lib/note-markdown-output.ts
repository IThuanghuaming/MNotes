import type { JSONContent } from "@tiptap/core";

function renderImageMarkdown(node: JSONContent) {
  const src = String(node.attrs?.src ?? "");
  const alt = String(node.attrs?.alt ?? "").replace(/[\[\]]/g, "");
  return src ? `![${alt}](${src})` : "";
}

function renderInlineMarkdown(nodes: JSONContent[] | undefined, inTable = false): string {
  if (!nodes?.length) return "";
  return nodes
    .map(node => {
      if (node.type === "hardBreak") return inTable ? "<br>" : "  \n";
      if (node.type === "inlineMath") return `\\(${node.attrs?.latex ?? ""}\\)`;
      if (node.type === "footnoteReference") return `[^${node.attrs?.label ?? ""}]`;
      if (node.type === "image") return renderImageMarkdown(node);
      if (node.type !== "text") return renderInlineMarkdown(node.content, inTable);
      let raw = node.text ?? "";
      if (!raw) return "";
      if (inTable) raw = raw.replace(/\r?\n/g, " ");
      const marks = node.marks ?? [];
      const codeMark = marks.find(m => m.type === "code");
      if (codeMark) {
        const delimiter = "`".repeat(1 + Math.max(0, ...(raw.match(/`+/g) ?? []).map(run => run.length)));
        const code = /^`|`$|^ .* $/.test(raw) ? ` ${raw} ` : raw;
        raw = `${delimiter}${code}${delimiter}`;
      } else {
        raw = raw.replace(/[\\`*_[\]~^$]/g, "\\$&");
        if (marks.some(m => m.type === "bold")) raw = `**${raw}**`;
        if (marks.some(m => m.type === "italic")) raw = `*${raw}*`;
        if (marks.some(m => m.type === "strike")) raw = `~~${raw}~~`;
        if (marks.some(m => m.type === "subscript")) raw = `~${raw}~`;
        if (marks.some(m => m.type === "superscript")) raw = `^${raw}^`;
      }
      if (inTable) raw = raw.replace(/\|/g, "\\|");
      const foreground = marks.find(m => m.type === "textColor")?.attrs?.color;
      const highlight = marks.find(m => m.type === "highlight");
      if (typeof foreground === "string" && /^#[\da-f]{6}$/i.test(foreground)) raw = `<span style="color:${foreground}">${raw}</span>`;
      if (highlight) {
        const color = highlight.attrs?.color;
        raw = typeof color === "string" && /^#[\da-f]{6}$/i.test(color)
          ? `<mark style="background-color:${color}">${raw}</mark>` : `==${raw}==`;
      }
      const linkMark = marks.find(m => m.type === "link");
      if (linkMark && typeof linkMark.attrs?.href === "string" && linkMark.attrs.href) {
        const href = linkMark.attrs.href;
        raw = `[${raw}](${/[()\s]/.test(href) ? "<" + href + ">" : href})`;
      }
      return raw;
    })
    .join("");
}

function renderListMarkdown(listNode: JSONContent, ordered: boolean, depth: number): string {
  const items = listNode.content ?? [];
  const indent = "  ".repeat(depth);
  const lines: string[] = [];
  items.forEach((item, idx) => {
    const marker = ordered ? `${Number(listNode.attrs?.start || 1) + idx}. ` :
      listNode.type === "taskList" ? `- [${item.attrs?.checked ? "x" : " "}] ` : "- ";
    const children = item.content ?? [];
    children.forEach((child, childIdx) => {
      if (child.type === "bulletList" || child.type === "taskList") {
        lines.push(renderListMarkdown(child, false, depth + 1));
      } else if (child.type === "orderedList") {
        lines.push(renderListMarkdown(child, true, depth + 1));
      } else {
        const text = child.type === "image" ? renderImageMarkdown(child) : renderInlineMarkdown(child.content);
        if (childIdx === 0) {
          lines.push(`${indent}${marker}${text}`);
        } else if (text) {
          lines.push(`${indent}   ${text}`);
        }
      }
    });
  });
  return lines.join("\n");
}

function renderTableMarkdown(tableNode: JSONContent): string {
  const rows = tableNode.content ?? [];
  if (!rows.length) return "";
  const matrix = rows.map(row =>
    (row.content ?? []).map(cell => {
      const cellParts = (cell.content ?? [])
        .map(block => (block.type === "image" ? renderImageMarkdown(block) : renderInlineMarkdown(block.content, true)).trim())
        .filter(Boolean);
      return cellParts.join("<br>");
    }),
  );
  const colCount = Math.max(1, ...matrix.map(r => r.length));
  const normalized = matrix.map(row => {
    const padded = [...row];
    while (padded.length < colCount) padded.push("");
    return `| ${padded.join(" | ")} |`;
  });
  const divider = `| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`;
  return [normalized[0], divider, ...normalized.slice(1)].join("\n");
}

function renderBlockMarkdown(node: JSONContent): string {
  switch (node.type) {
    case "heading": {
      const level = Math.min(Math.max(Number(node.attrs?.level) || 1, 1), 6);
      const text = renderInlineMarkdown(node.content).trim();
      return `${"#".repeat(level)} ${text}`;
    }
    case "paragraph":
      return renderInlineMarkdown(node.content);
    case "bulletList":
    case "taskList":
      return renderListMarkdown(node, false, 0);
    case "orderedList":
      return renderListMarkdown(node, true, 0);
    case "blockquote": {
      const inner = (node.content ?? []).map(renderBlockMarkdown).filter(Boolean).join("\n\n");
      return inner
        .split("\n")
        .map(line => (line ? `> ${line}` : ">"))
        .join("\n");
    }
    case "codeBlock": {
      const lang = typeof node.attrs?.language === "string" ? node.attrs.language : "";
      const code = (node.content ?? []).map(c => c.text ?? "").join("");
      const fence = "`".repeat(Math.max(3, 1 + Math.max(0, ...(code.match(/^ *`{3,}/gm) ?? []).map(line => line.trim().length))));
      return `${fence}${lang}\n${code}\n${fence}`;
    }
    case "blockMath":
      return `$$\n${node.attrs?.latex ?? ""}\n$$`;
    case "footnoteDefinition":
      return `[^${node.attrs?.label ?? ""}]: ${renderInlineMarkdown(node.content)}`;
    case "table":
      return renderTableMarkdown(node);
    case "horizontalRule":
      return "---";
    case "image":
      return renderImageMarkdown(node);
    default:
      return (node.content ?? []).map(renderBlockMarkdown).filter(Boolean).join("\n\n");
  }
}

export function noteBodyMarkdown(content: JSONContent) {
  return (content.content ?? []).map(renderBlockMarkdown).filter(block => block.trim()).join("\n\n");
}
