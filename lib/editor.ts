import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { DOMParser as ProseMirrorDOMParser } from "@tiptap/pm/model";
import { Selection } from "@tiptap/pm/state";
import { canSplit } from "@tiptap/pm/transform";
import type { Source } from "./assist";
import { markdown } from "./markdown";

export function insertAnswer(editor: Editor, anchor: number, content: string | DocumentFragment, sources: Source[], append = false) {
  const container = document.createElement("div");
  if (typeof content === "string") container.innerHTML = markdown.render(content);
  else container.append(content);
  for (const source of sources) {
    if (!/^https?:\/\//i.test(source.url)) continue;
    const paragraph = document.createElement("p");
    const link = document.createElement("a");
    link.href = source.url;
    link.textContent = source.title;
    paragraph.append(source.manual ? "来源（手贴原文） " : "来源 ", link);
    container.append(paragraph);
  }
  const fragment = ProseMirrorDOMParser.fromSchema(editor.schema).parse(container).content;
  if (!fragment.size) return false;
  const tr = closeHistory(editor.state.tr);
  if (append) {
    tr.insert(tr.doc.content.size, fragment);
    editor.view.dispatch(tr);
    editor.view.dispatch(closeHistory(editor.state.tr));
    return true;
  }
  const position = Math.min(Math.max(anchor, 0), tr.doc.content.size);
  const resolved = tr.doc.resolve(position);
  const excerpt = typeof content !== "string" && !sources.length && fragment.childCount === 1 &&
    fragment.firstChild?.type.name === "paragraph" ? fragment.firstChild.content : null;
  if (excerpt?.size && resolved.parent.inlineContent && !resolved.parent.type.spec.code) {
    tr.insert(position, excerpt);
    tr.setSelection(Selection.near(tr.doc.resolve(position + excerpt.size), -1));
    editor.view.dispatch(tr.scrollIntoView());
    editor.view.dispatch(closeHistory(editor.state.tr));
    editor.view.focus();
    return true;
  }
  let from = position;
  let to = position;
  if (resolved.depth === 1 && resolved.parent.isTextblock && !resolved.parent.content.size) {
    from = resolved.before(1);
    to = resolved.after(1);
  } else if (resolved.depth === 1 && (resolved.parentOffset === 0 || resolved.parentOffset === resolved.parent.content.size)) {
    from = to = resolved.parentOffset === 0 ? resolved.before(1) : resolved.after(1);
  } else if (resolved.depth && canSplit(tr.doc, position, resolved.depth)) {
    tr.split(position, resolved.depth);
    from = to = position + resolved.depth;
  } else if (resolved.depth) {
    from = to = resolved.after(1);
  }
  tr.replaceWith(from, to, fragment);
  tr.setSelection(Selection.near(tr.doc.resolve(from + fragment.size), -1)).scrollIntoView();
  editor.view.dispatch(tr);
  editor.view.dispatch(closeHistory(editor.state.tr));
  editor.view.focus();
  return true;
}

export function replaceAnswer(editor: Editor, from: number, to: number, value: string) {
  const container = document.createElement("div");
  container.innerHTML = markdown.render(value);
  const parser = ProseMirrorDOMParser.fromSchema(editor.schema);
  const slice = parser.parseSlice(container);
  if (!slice.content.size) return false;
  const tr = closeHistory(editor.state.tr);
  const parent = tr.doc.resolve(from).parent;
  if (parent.type.spec.code && parent === tr.doc.resolve(to).parent) {
    tr.insertText(value, from, to);
  } else if (slice.content.childCount === 1 && slice.content.firstChild?.isTextblock &&
      parent === tr.doc.resolve(to).parent) {
    tr.replaceWith(from, to, slice.content.firstChild.content);
  } else {
    tr.replace(from, to, slice);
  }
  if (!tr.docChanged) return false;
  editor.view.dispatch(tr);
  editor.view.dispatch(closeHistory(editor.state.tr));
  return true;
}
