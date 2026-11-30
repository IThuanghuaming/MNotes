import StarterKit from "@tiptap/starter-kit";
import { TableKit } from "@tiptap/extension-table";
import { Image } from "@tiptap/extension-image";
import { Extension, InputRule, Mark, Node, markInputRule, nodeInputRule } from "@tiptap/core";
import { CodeBlockLowlight } from "@tiptap/extension-code-block-lowlight";
import { BlockMath, InlineMath } from "@tiptap/extension-mathematics";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TextSelection } from "@tiptap/pm/state";
import { common, createLowlight } from "lowlight";
import { markdownLinkInput, parseStandaloneMarkdownLink } from "./note-markdown-input";

const lowlight = createLowlight(common);
const katexOptions = { throwOnError: false, trust: false, maxExpand: 200 };

const NoteInlineMath = InlineMath.extend({
  addInputRules() {
    return [...(this.parent?.() ?? []), nodeInputRule({
      find: /\\\(([^\\\n]*(?:\\[^)\n][^\\\n]*)*)\\\)$/,
      type: this.type,
      getAttributes: match => ({ latex: match[1] }),
    })];
  },
});

const NoteBlockMath = BlockMath.extend({
  addInputRules() {
    return [nodeInputRule({ find: /^\$\$(.+?)\$\$$/, type: this.type, getAttributes: match => ({ latex: match[1].trim() }) })];
  },
  addKeyboardShortcuts() {
    return {
      Enter: () => this.editor.commands.command(({ state, tr, dispatch }) => {
        const { $from, empty } = state.selection;
        if (!empty || $from.depth !== 1 || $from.parent.type.name !== "paragraph" ||
            $from.parent.textContent.trim() !== "$$" || $from.parentOffset !== $from.parent.content.size) return false;
        let start = $from.before();
        const lines: string[] = [];
        for (let i = $from.index(0) - 1; i >= 0; i--) {
          const block = state.doc.child(i);
          if (block.type.name !== "paragraph") return false;
          start -= block.nodeSize;
          if (block.textContent.trim() === "$$") {
            const latex = lines.reverse().join("\n").trim();
            if (!latex) return false;
            if (dispatch) {
              const math = this.type.create({ latex });
              tr.replaceWith(start, $from.after(), [math, state.schema.nodes.paragraph.create()]);
              tr.setSelection(TextSelection.create(tr.doc, start + math.nodeSize + 1)).scrollIntoView();
            }
            return true;
          }
          lines.push(block.textContent);
        }
        return false;
      }),
    };
  },
});

const MarkdownLink = Extension.create({
  name: "markdownLink",
  addInputRules() {
    return [new InputRule({
      find: markdownLinkInput,
      handler: ({ state, range, match }) => {
        const parsed = parseStandaloneMarkdownLink(match[0]);
        if (!parsed) return null;
        const { text, href } = parsed;
        const link = state.schema.marks.link.create({ href, target: "_blank", rel: "noopener noreferrer" });
        state.tr.insertText(text, range.from, range.to).addMark(range.from, range.from + text.length, link).removeStoredMark(link);
      },
    })];
  },
});

function scriptMark(name: string, tag: string, find: RegExp) {
  return Mark.create({
    name,
    excludes: "subscript superscript",
    parseHTML: () => [{ tag }],
    renderHTML: () => [tag, 0],
    addInputRules() { return [markInputRule({ find, type: this.type })]; },
  });
}

const FootnoteReference = Node.create({
  name: "footnoteReference", group: "inline", inline: true, atom: true,
  addAttributes: () => ({ label: { default: "", parseHTML: el => el.getAttribute("data-footnote-ref") } }),
  parseHTML: () => [{ tag: "sup[data-footnote-ref]", priority: 60 }],
  renderHTML: ({ node }) => ["sup", { "data-footnote-ref": node.attrs.label }, `[${node.attrs.label}]`],
});

const FootnoteDefinition = Node.create({
  name: "footnoteDefinition", group: "block", content: "inline*",
  addAttributes: () => ({ label: { default: "", parseHTML: el => el.getAttribute("data-footnote-definition") } }),
  parseHTML: () => [{ tag: "p[data-footnote-definition]", priority: 60 }],
  renderHTML: ({ node }) => ["p", { "data-footnote-definition": node.attrs.label }, 0],
});

const TextColor = Mark.create({
  name: "textColor",
  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: el => el.getAttribute("data-text-color"),
        renderHTML: ({ color }) => typeof color === "string" && /^#[\da-f]{6}$/i.test(color)
          ? { "data-text-color": color, style: `color: ${color}` } : {},
      },
    };
  },
  parseHTML: () => [{ tag: "span[data-text-color]" }],
  renderHTML: ({ HTMLAttributes }) => ["span", HTMLAttributes, 0],
});

const Highlight = Mark.create({
  name: "highlight",
  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: element => element.getAttribute("data-color") || element.style.backgroundColor || null,
        renderHTML: ({ color }) => typeof color === "string" && /^(?:#[\da-f]{3,8}|[a-z]+|(?:rgb|hsl)a?\([\d.%\s,+/-]+\))$/i.test(color)
          ? { "data-color": color, style: `background-color: ${color}` }
          : {},
      },
    };
  },
  parseHTML() { return [{ tag: "mark" }]; },
  renderHTML({ HTMLAttributes }) { return ["mark", HTMLAttributes, 0]; },
});

export const noteExtensions = [
  StarterKit.configure({
    codeBlock: false,
    heading: { levels: [1, 2, 3, 4, 5, 6] },
    link: { openOnClick: false },
  }),
  CodeBlockLowlight.configure({ lowlight, defaultLanguage: "plaintext" }),
  TableKit.configure({
    table: { resizable: false },
  }),
  Image.configure({
    allowBase64: true,
    inline: false,
  }),
  Highlight,
  TextColor,
  TaskList,
  TaskItem.configure({ nested: true, a11y: { checkboxLabel: node => `任务：${node.textContent || "空白任务"}` } }),
  NoteInlineMath.configure({ katexOptions }),
  NoteBlockMath.configure({ katexOptions }),
  MarkdownLink,
  scriptMark("subscript", "sub", /(?:^|[^~])(~([^~\s]+)~)$/),
  scriptMark("superscript", "sup", /(?:^|[^^])(\^([^^\s]+)\^)$/),
  FootnoteReference,
  FootnoteDefinition,
];
