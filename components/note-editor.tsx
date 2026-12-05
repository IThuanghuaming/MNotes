"use client";

import { ClipboardItems, ContextMenu, type MenuPoint } from "./context-menu";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { getMarkRange } from "@tiptap/core";
import { DOMParser as ProseMirrorDOMParser, type Slice } from "@tiptap/pm/model";
import { closeHistory } from "@tiptap/pm/history";
import {
  Bold, Braces, Check, ChevronDown, CircleAlert, Cloud, Code2, Download, FileSpreadsheet, FileText,
  Folder as FolderIcon, Heading1, Heading2, Italic, Link2, List, ListOrdered, ListTree, MoreHorizontal,
  Plus, Quote as QuoteIcon, Redo2, RefreshCw, Sigma, Sparkles, Table2, Trash2, Undo2, X,
} from "lucide-react";
import { type CSSProperties, type FormEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Assistant, type Quote } from "@/components/assistant";
import { GalaxyCheckbox, GalaxyField, GalaxyGlassModal, GalaxyIconButton, GalaxyInput, GalaxyPrimaryButton, GalaxySelect, GalaxySurfaceButton, GalaxyTextarea } from "@/components/galaxy-ui";
import { NoteColorPicker } from "@/components/note-color-picker";
import { assistLimits, exceedsTranslationLimit, translationLanguages, translationLimitMessage, type SelectionAction, type SelectionRequest } from "@/lib/assist";
import { insertAnswer, replaceAnswer } from "@/lib/editor";
import { noteExtensions } from "@/lib/extensions";
import { looksLikeNoteMarkdown, noteMarkdown, parseStandaloneMarkdownLink, prepareNoteMarkdown } from "@/lib/note-markdown-input";
import { noteBodyMarkdown } from "@/lib/note-markdown-output";
import { countWords, untitled, type Folder, type Note, type NoteContent } from "@/lib/note";

export type PaperSnapshot = { id: string; title: string; bodyHtml: string; emptyBody: boolean };
export type OutgoingPaper = PaperSnapshot & { key: number };
type Bookmarks = { caret: number; quote?: Quote };
type TocHeading = { pos: number; level: number; text: string };
type ExportKind = "docx" | "pdf" | "md";
type SelectionAnchor = { top: number; left: number; placeAbove: boolean };
type Replacement = { from: number; to: number; original: Slice };
type FormulaMode = "inline" | "block";
type MarkupEdit = { value: string } & (
  | { kind: "markdown"; original: string }
  | { kind: "formula"; original: string; pos: number }
  | { kind: "insertFormula"; mode: FormulaMode }
);

const tocWidthKey = "mnotes:toc-width";
const defaultTocWidth = 236;
const clampTocWidth = (value: number) => Math.round(Math.min(Math.max(value, 180), 380));
const gridSide = 8;

const stamp = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
});
const labels = {
  saved: "已保存", waiting: "等待保存…", saving: "正在保存…", error: "保存失败",
  conflict: "检测到版本冲突 · 本页改动尚未保存",
};
const headingOptions = [
  { value: "p", label: "正文" },
  { value: "1", label: "H1 一级标题" },
  { value: "2", label: "H2 二级标题" },
  { value: "3", label: "H3 三级标题" },
  { value: "4", label: "H4 四级标题" },
  { value: "5", label: "H5 五级标题" },
  { value: "6", label: "H6 六级标题" },
];
const baseLanguages = [
  { value: "", label: "纯文本" },
  { value: "java", label: "Java" },
  { value: "javascript", label: "JavaScript" },
  { value: "typescript", label: "TypeScript" },
  { value: "python", label: "Python" },
  { value: "sql", label: "SQL" },
  { value: "bash", label: "Shell" },
  { value: "json", label: "JSON" },
  { value: "xml", label: "HTML / XML" },
  { value: "css", label: "CSS" },
  { value: "cpp", label: "C++" },
  { value: "go", label: "Go" },
  { value: "rust", label: "Rust" },
];
const formulaOptions: { value: FormulaMode; label: string }[] = [
  { value: "inline", label: "行内公式" },
  { value: "block", label: "公式块" },
];

function sanitizeDownloadBase(rawTitle: string): string {
  const base = rawTitle.trim() || untitled;
  let cleaned = base.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, "_").replace(/\s+/g, " ").replace(/^[.\s]+|[.\s]+$/g, "");
  if (!cleaned) cleaned = untitled;
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(cleaned)) cleaned = `_${cleaned}`;
  return cleaned.slice(0, 120);
}

function readBookmarks(key: string): Bookmarks {
  try {
    const { caret = 1, quote } = JSON.parse(sessionStorage.getItem(key) ?? "null") ?? {};
    return { caret, quote };
  } catch {
    return { caret: 1 };
  }
}

function ToolDisclosure({ id, open, className, children }: {
  id: string; open: boolean; className: string; children: ReactNode;
}) {
  return (
    <div className="tool-disclosure" id={id} data-open={open || undefined}>
      <div className={className}>{children}</div>
    </div>
  );
}

function ToolbarButton({ label, active, disabled, onClick, children }: {
  label: string; active?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode;
}) {
  return (
    <GalaxyIconButton
      className="format-button" type="button" title={label} aria-label={label}
      aria-pressed={active} active={active} disabled={disabled}
      onMouseDown={e => e.preventDefault()} onClick={onClick}
    >
      {children}
    </GalaxyIconButton>
  );
}

function findHeadingElement(editor: NonNullable<ReturnType<typeof useEditor>>, pos: number): HTMLElement | null {
  if (editor.isDestroyed) return null;
  const direct = editor.view.nodeDOM(pos);
  if (direct instanceof HTMLElement) return direct;
  try {
    const domPos = editor.view.domAtPos(Math.min(pos + 1, editor.state.doc.content.size));
    const el = domPos.node instanceof HTMLElement ? domPos.node : domPos.node.parentElement;
    return el?.closest("h1,h2,h3,h4,h5,h6") ?? null;
  } catch {
    return null;
  }
}

function renderEditableMarkdown(text: string) {
  const root = document.createElement("div");
  root.innerHTML = noteMarkdown.render(text);
  prepareNoteMarkdown(root);
  return root;
}

export function NoteEditor({
  note, folders, saveStatus, saveError, switching, onChange, onMove, onDelete, onRetry,
  assistantOpen, setAssistantOpen, tocOpen, setTocOpen, onFlushBeforeExport, isNoteCurrent,
  outgoing, onSnapshot,
}: {
  note: Note;
  folders: Folder[];
  saveStatus: keyof typeof labels;
  saveError?: string;
  switching: boolean;
  onChange: (patch: Partial<NoteContent>) => void;
  onMove: (folderId: string | null) => void;
  onDelete: () => void;
  onRetry: () => void;
  assistantOpen: boolean;
  setAssistantOpen: (open: boolean) => void;
  tocOpen: boolean;
  setTocOpen: (open: boolean) => void;
  onFlushBeforeExport: () => Promise<boolean>;
  isNoteCurrent: (since?: number) => number | false;
  outgoing?: OutgoingPaper;
  onSnapshot?: (snapshot: PaperSnapshot) => void;
}) {
  const storageKey = "mnotes:positions:" + note.id;
  const [initial] = useState(() => readBookmarks(storageKey));
  const [quote, setQuote] = useState<Quote | undefined>(initial.quote);
  const [selectionRequest, setSelectionRequest] = useState<SelectionRequest>();
  const [context, setContext] = useState<MenuPoint>();
  const tableAnchor = useRef<MenuPoint | undefined>(undefined);
  const [markupEdit, setMarkupEdit] = useState<MarkupEdit>();
  const [askMenu, setAskMenu] = useState<"actions" | "languages">();
  const [askError, setAskError] = useState("");
  const askPopupRef = useRef<HTMLDivElement>(null);
  const askMenuRef = useRef<HTMLDivElement>(null);
  const askRangeRef = useRef<Replacement>(null);
  const focusAskMenuRef = useRef(false);
  const replacements = useRef(new Map<string, Replacement>());
  const marks = useRef(initial);
  const scrollRef = useRef<HTMLDivElement>(null);
  const tocRef = useRef<HTMLElement>(null);
  const tocGrab = useRef(0);
  const flashTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [activeHeadingPos, setActiveHeadingPos] = useState<number>();
  const [selectionAnchor, setSelectionAnchor] = useState<SelectionAnchor | null>(null);
  const pointerSelectingRef = useRef(false);
  const dismissedSelectionRef = useRef("");
  const refreshAnchorRef = useRef<() => void>(() => {});

  const [tocWidth, setTocWidth] = useState(() => {
    try {
      const stored = Number(localStorage.getItem(tocWidthKey));
      if (stored) return clampTocWidth(stored);
    } catch {}
    return defaultTocWidth;
  });
  const [tocResizing, setTocResizing] = useState(false);
  const [tocReady, setTocReady] = useState(false);

  const [tablePickerOpen, setTablePickerOpen] = useState(false);
  const [formatGroup, setFormatGroup] = useState<"insert" | "extra">();
  const [hoverCell, setHoverCell] = useState<{ rows: number; cols: number }>({ rows: 3, cols: 3 });
  const [customRows, setCustomRows] = useState("3");
  const [customCols, setCustomCols] = useState("4");
  const [withHeader, setWithHeader] = useState(true);
  const [tablePopoverPos, setTablePopoverPos] = useState<{ top: number; left: number }>();
  const tableBtnRef = useRef<HTMLButtonElement>(null);
  const tablePopoverRef = useRef<HTMLDivElement>(null);

  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [moreActionsOpen, setMoreActionsOpen] = useState(false);
  const [exporting, setExporting] = useState<ExportKind>();
  const [exportError, setExportError] = useState("");
  const [exportMenuPos, setExportMenuPos] = useState<{ top: number; left: number }>();
  const exportBtnRef = useRef<HTMLButtonElement>(null);
  const exportMenuRef = useRef<HTMLDivElement>(null);

  const [linkModal, setLinkModal] = useState<{
    value: string; text: string; originalText: string; hasExisting: boolean; range: { from: number; to: number };
  }>();
  const [linkError, setLinkError] = useState("");

  useEffect(() => {
    const frame = requestAnimationFrame(() => setTocReady(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    if (!tocReady || tocResizing) return;
    try { localStorage.setItem(tocWidthKey, String(tocWidth)); } catch {}
  }, [tocReady, tocResizing, tocWidth]);

  function persist() {
    try { sessionStorage.setItem(storageKey, JSON.stringify(marks.current)); } catch {}
  }

  const [ghost, setGhost] = useState<OutgoingPaper | undefined>(outgoing);
  const didInitialFocusRef = useRef(false);
  const onSnapshotRef = useRef(onSnapshot);
  onSnapshotRef.current = onSnapshot;

  useEffect(() => {
    if (!ghost) return;
    const timer = window.setTimeout(() => setGhost(undefined), 280);
    return () => window.clearTimeout(timer);
  }, [ghost]);

  const editor = useEditor({
    immediatelyRender: false,
    extensions: noteExtensions,
    content: note.content,
    editorProps: {
      attributes: { class: "note-body", role: "textbox", "aria-label": "笔记正文", "aria-multiline": "true", spellcheck: "false" },
      handlePaste(view, event) {
        const text = event.clipboardData?.getData("text/plain") ?? "";
        if (!text || view.state.selection.$from.parent.type.spec.code) return false;
        const trimmed = text.trim();
        const standaloneFormula = /^(?:\\\([^\r\n]+\\\)|\$\$[\s\S]+\$\$)$/.test(trimmed);
        const standaloneLink = parseStandaloneMarkdownLink(trimmed);
        if (!standaloneLink && !looksLikeNoteMarkdown(text)) return false;
        if (event.clipboardData?.getData("text/html") && !standaloneFormula && !standaloneLink) return false;
        const markdown = standaloneLink ? `[${standaloneLink.text}](<${standaloneLink.href}>)` : standaloneFormula ? trimmed : text;
        const slice = ProseMirrorDOMParser.fromSchema(view.state.schema).parseSlice(renderEditableMarkdown(markdown));
        event.preventDefault();
        view.dispatch(closeHistory(view.state.tr).replaceSelection(slice).scrollIntoView());
        return true;
      },
      handleClickOn(_view, _pos, node, nodePos, event, direct) {
        if (!direct || event.ctrlKey || event.metaKey || !["inlineMath", "blockMath"].includes(node.type.name)) return false;
        const value = String(node.attrs.latex ?? "");
        setMarkupEdit({ kind: "formula", pos: nodePos, original: value, value });
        return true;
      },
      handleClick(_view, _pos, event) {
        if (!event.ctrlKey && !event.metaKey) return false;
        const link = event.target instanceof Element && event.target.closest<HTMLAnchorElement>("a[href]");
        if (!link || !/^https?:\/\//i.test(link.href)) return false;
        window.open(link.href, "_blank", "noopener,noreferrer");
        return true;
      },
    },
    onFocus({ editor }) {
      marks.current.caret = editor.state.selection.to;
      persist();
      dismissedSelectionRef.current = "";
      requestAnimationFrame(() => refreshAnchorRef.current());
    },
    onBlur() {
      requestAnimationFrame(() => refreshAnchorRef.current());
    },
    onSelectionUpdate({ editor }) {
      if (editor.isFocused) {
        marks.current.caret = editor.state.selection.to;
        persist();
      }
      const { from, to } = editor.state.selection;
      if (dismissedSelectionRef.current && dismissedSelectionRef.current !== `${from}:${to}`) {
        dismissedSelectionRef.current = "";
      }
      if (!pointerSelectingRef.current) {
        requestAnimationFrame(() => refreshAnchorRef.current());
      }
    },
    onTransaction({ transaction }) {
      if (!transaction.docChanged) return;
      for (const [key, range] of replacements.current) {
        let { from, to } = range;
        let changed = false;
        for (const map of transaction.mapping.maps) {
          map.forEach((start, end) => {
            if (start < to && end > from) changed = true;
          });
          from = map.map(from, 1);
          to = map.map(to, -1);
        }
        if (changed || from >= to || !transaction.doc.slice(from, to).eq(range.original)) replacements.current.delete(key);
        else replacements.current.set(key, { ...range, from, to });
      }
      marks.current.caret = transaction.mapping.map(marks.current.caret);
      persist();
    },
    onUpdate({ editor }) {
      onChange({ content: editor.getJSON() });
      onSnapshotRef.current?.({
        id: note.id,
        title: note.title,
        bodyHtml: editor.view.dom.innerHTML,
        emptyBody: editor.isEmpty,
      });
    },
  });

  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (!didInitialFocusRef.current) {
      didInitialFocusRef.current = true;
      editor.commands.focus(Math.min(marks.current.caret, editor.state.doc.content.size));
    }
    onSnapshotRef.current?.({
      id: note.id,
      title: note.title,
      bodyHtml: editor.view.dom.innerHTML,
      emptyBody: editor.isEmpty,
    });
  }, [editor, note.id, note.title]);

  const tools = useEditorState({
    editor,
    selector: ({ editor }) => {
      if (!editor) return null;
      const headings: TocHeading[] = [];
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === "heading") {
          const text = node.textContent.trim();
          if (text) headings.push({ pos, level: Math.min(Math.max(Number(node.attrs.level) || 1, 1), 6), text });
          return false;
        }
      });
      let activeHeadingLevel = 0;
      for (const lv of [1, 2, 3, 4, 5, 6] as const) {
        if (editor.isActive("heading", { level: lv })) { activeHeadingLevel = lv; break; }
      }
      return {
        empty: editor.isEmpty,
        bold: editor.isActive("bold"),
        italic: editor.isActive("italic"),
        headingLevel: activeHeadingLevel,
        h1: activeHeadingLevel === 1,
        h2: activeHeadingLevel === 2,
        unordered: editor.isActive("bulletList"),
        ordered: editor.isActive("orderedList"),
        quote: editor.isActive("blockquote"),
        code: editor.isActive("codeBlock"),
        language: editor.getAttributes("codeBlock").language as string | undefined,
        table: editor.isActive("table"),
        link: editor.isActive("link"),
        undo: editor.can().undo(),
        redo: editor.can().redo(),
        selected: !editor.state.selection.empty,
        color: editor.getAttributes("textColor").color as string | undefined,
        highlight: editor.getAttributes("highlight").color as string | undefined,
        words: countWords(editor.state.doc.textBetween(0, editor.state.doc.content.size, "\n", "\n")),
        headings,
      };
    },
  });

  function applyColor(mark: "textColor" | "highlight", color: string | null) {
    if (!editor) return;
    const chain = editor.chain().focus().command(({ tr }) => { closeHistory(tr); return true; });
    if (color) chain.setMark(mark, { color }).run();
    else chain.unsetMark(mark).run();
  }

  function saveMarkup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor || !markupEdit) return;
    if (markupEdit.kind === "insertFormula") {
      const latex = markupEdit.value.trim();
      if (!latex) return;
      const chain = editor.chain().focus().command(({ tr }) => { closeHistory(tr); return true; });
      if (markupEdit.mode === "inline") chain.insertInlineMath({ latex }).run();
      else chain.insertBlockMath({ latex }).run();
    } else if (markupEdit.value !== markupEdit.original) {
      if (markupEdit.kind === "markdown") {
        editor.chain().command(({ tr }) => { closeHistory(tr); return true; })
          .setContent(renderEditableMarkdown(markupEdit.value).innerHTML).focus().run();
      } else if (markupEdit.value.trim()) {
        const at = markupEdit.pos;
        const target = editor.state.doc.nodeAt(at);
        if (target && ["inlineMath", "blockMath"].includes(target.type.name) && target.attrs.latex === markupEdit.original) {
          editor.view.dispatch(closeHistory(editor.state.tr).setNodeMarkup(at, null, { latex: markupEdit.value.trim() }));
          editor.commands.focus();
        }
      }
    }
    setMarkupEdit(undefined);
  }

  const headings = tools?.headings ?? [];
  const minHeadingLevel = headings.length ? Math.min(...headings.map(item => item.level)) : 1;

  function syncActiveHeading() {
    if (!editor || !scrollRef.current || !headings.length) { setActiveHeadingPos(undefined); return; }
    const containerTop = scrollRef.current.getBoundingClientRect().top;
    let current = headings[0]?.pos;
    for (const item of headings) {
      const el = findHeadingElement(editor, item.pos);
      if (el && el.getBoundingClientRect().top - containerTop <= 96) current = item.pos;
    }
    setActiveHeadingPos(current);
  }

  function refreshSelectionAnchor() {
    const scroller = scrollRef.current;
    const focusInPopup = askPopupRef.current?.contains(document.activeElement);
    if (!editor || !scroller || pointerSelectingRef.current) {
      setSelectionAnchor(null);
      setAskMenu(undefined);
      return;
    }
    const { from, to, empty } = editor.state.selection;
    if (empty) {
      dismissedSelectionRef.current = "";
      setSelectionAnchor(null);
      setAskMenu(undefined);
      return;
    }
    const key = `${from}:${to}`;
    if (dismissedSelectionRef.current === key) {
      setSelectionAnchor(null);
      return;
    }
    const text = editor.state.doc.textBetween(from, to, "\n").trim();
    if (!text) {
      setSelectionAnchor(null);
      return;
    }

    const domSel = window.getSelection();
    const range = domSel && domSel.rangeCount > 0 && !domSel.isCollapsed ? domSel.getRangeAt(0) : null;
    const domInsideEditor = Boolean(range && editor.view.dom.contains(range.commonAncestorContainer));

    if (!editor.isFocused && !domInsideEditor && !focusInPopup) {
      setSelectionAnchor(null);
      return;
    }

    const scrollerRect = scroller.getBoundingClientRect();
    let rectTop: number;
    let rectBottom: number;
    let anchorX: number;

    if (range && domInsideEditor) {
      const domRect = range.getBoundingClientRect();
      const rawRects = Array.from(range.getClientRects()).filter(r => r.width > 0 || r.height > 0);
      if (rawRects.length > 0) {
        const firstRect = rawRects[0];
        const lastRect = rawRects[rawRects.length - 1];
        rectTop = firstRect.top;
        rectBottom = lastRect.bottom;
        anchorX = rawRects.length === 1
          ? (lastRect.left + lastRect.right) / 2
          : Math.max(domRect.left + 44, Math.min(lastRect.right, domRect.right - 20));
      } else {
        const start = editor.view.coordsAtPos(from);
        const end = editor.view.coordsAtPos(to);
        rectTop = Math.min(start.top, end.top);
        rectBottom = Math.max(start.bottom, end.bottom);
        anchorX = (start.left + end.right) / 2;
      }
    } else {
      const start = editor.view.coordsAtPos(from);
      const end = editor.view.coordsAtPos(to);
      rectTop = Math.min(start.top, end.top);
      rectBottom = Math.max(start.bottom, end.bottom);
      anchorX = (start.left + end.right) / 2;
    }

    if (rectBottom < scrollerRect.top + 4 || rectTop > scrollerRect.bottom - 4) {
      setSelectionAnchor(null);
      return;
    }

    const btnHeight = 34;
    const btnHalfWidth = 44;
    const gap = 8;
    const spaceBelow = scrollerRect.bottom - rectBottom;
    const placeAbove = spaceBelow < btnHeight + gap + 8 && rectTop - scrollerRect.top > btnHeight + gap + 8;

    const top = placeAbove
      ? Math.max(Math.round(scrollerRect.top + 6), Math.round(rectTop - gap))
      : Math.min(Math.round(scrollerRect.bottom - btnHeight - 6), Math.round(rectBottom + gap));

    const left = Math.min(
      Math.max(Math.round(anchorX), Math.round(scrollerRect.left + btnHalfWidth + 8)),
      Math.round(scrollerRect.right - btnHalfWidth - 8),
    );

    setSelectionAnchor(prev =>
      prev && prev.top === top && prev.left === left && prev.placeAbove === placeAbove
        ? prev
        : { top, left, placeAbove },
    );
  }

  refreshAnchorRef.current = refreshSelectionAnchor;

  useEffect(() => {
    syncActiveHeading();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, headings.length]);

  useEffect(() => {
    const finishPointerSelect = () => {
      if (!pointerSelectingRef.current) return;
      pointerSelectingRef.current = false;
      refreshAnchorRef.current();
      requestAnimationFrame(() => refreshAnchorRef.current());
    };
    const onSelectionChange = () => {
      if (!pointerSelectingRef.current) refreshAnchorRef.current();
    };
    const onResize = () => refreshAnchorRef.current();

    window.addEventListener("mouseup", finishPointerSelect, true);
    window.addEventListener("pointerup", finishPointerSelect, true);
    window.addEventListener("dragend", finishPointerSelect, true);
    window.addEventListener("resize", onResize);
    document.addEventListener("selectionchange", onSelectionChange);

    const observer = scrollRef.current ? new ResizeObserver(onResize) : null;
    if (scrollRef.current) observer?.observe(scrollRef.current);

    return () => {
      window.removeEventListener("mouseup", finishPointerSelect, true);
      window.removeEventListener("pointerup", finishPointerSelect, true);
      window.removeEventListener("dragend", finishPointerSelect, true);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("selectionchange", onSelectionChange);
      observer?.disconnect();
    };
  }, [editor]);

  useLayoutEffect(() => {
    const popup = askPopupRef.current;
    const menu = askMenuRef.current;
    if (!askMenu || !selectionAnchor || !popup || !menu) return;

    const positionMenu = () => {
      const trigger = popup.getBoundingClientRect();
      const scroller = scrollRef.current?.getBoundingClientRect();
      const viewport = window.visualViewport;
      const inset = 8;
      const gap = 5;
      const left = (viewport?.offsetLeft ?? 0) + inset;
      const right = (viewport?.offsetLeft ?? 0) + (viewport?.width ?? document.documentElement.clientWidth) - inset;
      const top = Math.max((viewport?.offsetTop ?? 0) + inset, (scroller?.top ?? 0) + inset);
      const bottom = Math.min(
        (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight) - inset,
        (scroller?.bottom ?? window.innerHeight) - inset,
      );

      menu.style.maxWidth = `${right - left}px`;
      const height = menu.scrollHeight + menu.offsetHeight - menu.clientHeight;
      const above = trigger.top - top - gap;
      const below = bottom - trigger.bottom - gap;
      const openAbove = below < height && (above >= height || above > below);
      const centered = trigger.left + (trigger.width - menu.offsetWidth) / 2;
      menu.style.left = `${Math.max(left, Math.min(centered, right - menu.offsetWidth)) - trigger.left}px`;
      menu.style.maxHeight = `${Math.max(0, openAbove ? above : below)}px`;
      menu.dataset.above = String(openAbove);
    };

    positionMenu();
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", positionMenu);
    viewport?.addEventListener("scroll", positionMenu);
    return () => {
      viewport?.removeEventListener("resize", positionMenu);
      viewport?.removeEventListener("scroll", positionMenu);
    };
  }, [askMenu, askError, selectionAnchor]);

  useLayoutEffect(() => {
    if (askMenuRef.current) askMenuRef.current.scrollTop = 0;
    if (askMenu && focusAskMenuRef.current) {
      focusAskMenuRef.current = false;
      askMenuRef.current?.querySelector("button")?.focus({ preventScroll: true });
    }
  }, [askMenu]);

  useLayoutEffect(() => {
    const menu = askMenuRef.current;
    if (askError && menu) menu.scrollTop = menu.scrollHeight;
  }, [askError]);

  useEffect(() => {
    if (!askMenu || !selectionAnchor) {
      askRangeRef.current = null;
      return;
    }
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Node && !askPopupRef.current?.contains(event.target)) setAskMenu(undefined);
    }
    document.addEventListener("pointerdown", dismiss, true);
    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [askMenu, Boolean(selectionAnchor)]);

  useEffect(() => () => clearTimeout(flashTimer.current), []);

  useLayoutEffect(() => {
    if (!tablePickerOpen || !tableBtnRef.current) return;
    if (tableAnchor.current) {
      const { x, y } = tableAnchor.current;
      setTablePopoverPos({ left: Math.max(8, Math.min(x, innerWidth - 256)), top: Math.max(8, Math.min(y, innerHeight - 350)) });
      tableAnchor.current = undefined;
      return;
    }
    const rect = tableBtnRef.current.getBoundingClientRect();
    const left = Math.max(8, Math.min(Math.round(rect.left), window.innerWidth - 256));
    setTablePopoverPos({ top: Math.round(rect.bottom + 6), left });
  }, [tablePickerOpen]);

  useEffect(() => {
    if (!tablePickerOpen) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (tableBtnRef.current?.contains(target) || tablePopoverRef.current?.contains(target)) return;
      setTablePickerOpen(false);
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setTablePickerOpen(false); };
    const onResize = () => setTablePickerOpen(false);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    };
  }, [tablePickerOpen]);

  useLayoutEffect(() => {
    if (!exportMenuOpen || !exportBtnRef.current) return;
    const rect = exportBtnRef.current.getBoundingClientRect();
    const left = Math.max(8, Math.min(Math.round(rect.right - 220), window.innerWidth - 228));
    setExportMenuPos({ top: Math.round(rect.bottom + 6), left });
  }, [exportMenuOpen]);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (exportBtnRef.current?.contains(target) || exportMenuRef.current?.contains(target)) return;
      setExportMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setExportMenuOpen(false); };
    const onResize = () => setExportMenuOpen(false);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    };
  }, [exportMenuOpen]);
  function jumpToHeading(pos: number) {
    if (!editor || !scrollRef.current) return;
    const target = findHeadingElement(editor, pos);
    const container = scrollRef.current;
    setActiveHeadingPos(pos);
    if (target) {
      const containerRect = container.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const nextTop = Math.max(0, container.scrollTop + (targetRect.top - containerRect.top) - 24);
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      container.scrollTo({ top: nextTop, behavior: reduced ? "auto" : "smooth" });
      for (const prev of container.querySelectorAll("[data-toc-flash]")) prev.removeAttribute("data-toc-flash");
      target.setAttribute("data-toc-flash", "true");
      clearTimeout(flashTimer.current);
      flashTimer.current = setTimeout(() => target.removeAttribute("data-toc-flash"), 950);
    }
    const safePos = Math.min(pos + 1, editor.state.doc.content.size);
    marks.current.caret = safePos;
    persist();
    editor.commands.setTextSelection(safePos);
  }

  function applyHeadingOption(val: string) {
    if (!editor) return;
    if (val === "p") { editor.chain().focus().setParagraph().run(); return; }
    const level = Number(val) as 1 | 2 | 3 | 4 | 5 | 6;
    if (level >= 1 && level <= 6) editor.chain().focus().setHeading({ level }).run();
  }

  function insertCustomTable(rows: number, cols: number) {
    if (!editor) return;
    const safeRows = Math.min(Math.max(Math.trunc(rows) || 3, 1), 30);
    const safeCols = Math.min(Math.max(Math.trunc(cols) || 3, 1), 16);
    editor.chain().focus().insertTable({ rows: safeRows, cols: safeCols, withHeaderRow: withHeader }).run();
    setTablePickerOpen(false);
  }

  async function handleExport(format: ExportKind) {
    setExportMenuOpen(false);
    if (exporting) return;
    setExportError("");
    setExporting(format);
    try {
      const flushed = await onFlushBeforeExport();
      if (!flushed) throw new Error("当前笔记存在未保存冲突或保存失败，请先处理后再导出。");
      let blob: Blob;
      if (format === "pdf" && window.mnotesDesktop) {
        // 桌面版由 Electron 用同一份打印 HTML 生成 PDF，不依赖本机安装的 Chrome 或 Edge。
        try {
          blob = new Blob([await window.mnotesDesktop.printNotePdf(note.id)], { type: "application/pdf" });
        } catch {
          throw new Error("生成 PDF 失败，请稍后重试。");
        }
      } else {
        const response = await fetch(`/api/notes/${encodeURIComponent(note.id)}/export?format=${format}`);
        if (!response.ok) {
          let reason = "导出笔记失败，请稍后重试。";
          try {
            const errJson = (await response.json()) as { error?: string };
            if (errJson.error) reason = errJson.error;
          } catch {}
          throw new Error(reason);
        }
        blob = await response.blob();
      }
      const extension = blob.type === "application/zip" && format === "md" ? "zip" : format;
      const downloadName = `${sanitizeDownloadBase(note.title)}.${extension}`;
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = downloadName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
    } catch (error) {
      setExportError(error instanceof Error ? error.message : "导出笔记失败，请稍后重试。");
    } finally {
      setExporting(undefined);
    }
  }

  function ask(action?: SelectionAction) {
    const range = askRangeRef.current;
    if (!editor || !range) return;
    const { from, to, original } = range;
    const doc = editor.state.doc;
    if (to > doc.content.size || !doc.slice(from, to).eq(original)) {
      setAskError("原选区已变化，请重新选择正文。");
      return;
    }
    const selected = doc.textBetween(from, to, "\n");
    if (!selected.trim()) return;
    if (action?.kind === "translate" && exceedsTranslationLimit(selected)) {
      setAskError(translationLimitMessage);
      return;
    }
    if (action?.kind === "polish" && selected.length > assistLimits.quote) {
      setAskError(`请将选区缩短到 ${assistLimits.quote} 字以内。`);
      return;
    }
    const text = action ? selected : selected.trim().slice(0, assistLimits.quote);
    dismissedSelectionRef.current = `${from}:${to}`;
    setSelectionAnchor(null);
    setAskMenu(undefined);
    const next = { key: crypto.randomUUID(), text };
    if (action) {
      if (replacements.current.size >= 24) replacements.current.delete(replacements.current.keys().next().value!);
      replacements.current.set(next.key, range);
      setSelectionRequest({ ...action, ...next });
      setAssistantOpen(true);
      return;
    }
    marks.current.caret = to;
    marks.current.quote = next;
    persist();
    setQuote(next);
    setAssistantOpen(true);
  }

  function openLinkModal() {
    if (!editor) return;
    const currentHref = (editor.getAttributes("link").href as string | undefined) ?? "";
    const { selection, schema, doc } = editor.state;
    const existing = currentHref && selection.empty ? getMarkRange(selection.$from, schema.marks.link, { href: currentHref }) : undefined;
    const range = existing ?? { from: selection.from, to: selection.to };
    const originalText = doc.textBetween(range.from, range.to, "\n");
    const parsed = selection.empty ? undefined : parseStandaloneMarkdownLink(originalText.trim());
    setLinkError("");
    setLinkModal({
      value: parsed?.href ?? currentHref, text: parsed?.text ?? originalText,
      originalText, hasExisting: Boolean(currentHref), range,
    });
  }

  function closeLinkModal() {
    setLinkModal(undefined);
    setLinkError("");
    editor?.commands.focus();
  }

  function removeLink() {
    if (!editor) return;
    editor.chain().focus().extendMarkRange("link").unsetLink().run();
    setLinkModal(undefined);
    setLinkError("");
  }

  function submitLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor || !linkModal) return;
    const value = linkModal.value.trim();
    const namedLink = parseStandaloneMarkdownLink(value);
    const href = namedLink?.href ?? value;
    if (!href) { removeLink(); return; }
    try {
      const url = new URL(href);
      if (!["http:", "https:"].includes(url.protocol)) throw new Error("invalid link");
      const { range, originalText } = linkModal;
      const editedText = linkModal.text === originalText ? namedLink?.text ?? originalText : linkModal.text.trim();
      const label = editedText || originalText || url.href;
      if (range.from === range.to || label !== originalText) {
        editor.chain().focus().insertContentAt(range, { type: "text", text: label, marks: [{ type: "link", attrs: { href: url.href } }] }).run();
      } else {
        editor.chain().focus().setTextSelection(range).setLink({ href: url.href }).run();
      }
      setLinkModal(undefined);
      setLinkError("");
    } catch {
      setLinkError("请输入完整的 HTTP 或 HTTPS 链接。");
    }
  }

  const languageValue = tools?.language ?? "";
  const languageOptions = baseLanguages.some(item => item.value === languageValue)
    ? baseLanguages
    : [...baseLanguages, { value: languageValue, label: languageValue }];

  const folderOptions = [
    { value: "", label: "未分类" },
    ...folders.map(folder => ({ value: folder.id, label: folder.name })),
  ];
  const currentHeadingValue = tools?.headingLevel ? String(tools.headingLevel) : "p";

  return (
    <>
      <div className="toc-backdrop" data-open={tocOpen} aria-hidden="true" onClick={() => setTocOpen(false)} />
      <aside
        ref={tocRef}
        className="toc-sidebar"
        aria-label="笔记目录"
        data-open={tocOpen}
        data-ready={tocReady || undefined}
        data-resizing={tocResizing || undefined}
        aria-hidden={!tocOpen}
        inert={!tocOpen}
        style={{ "--toc-width": tocWidth + "px" } as CSSProperties}
      >
        <div className="toc-inner">
          <header className="toc-header">
            <div className="toc-title">
              <ListTree size={15} aria-hidden="true" />
              <h2>目录</h2>
              {headings.length > 0 && <span className="library-count">{headings.length}</span>}
            </div>
            <GalaxyIconButton type="button" aria-label="收起目录" title="收起目录" onClick={() => setTocOpen(false)}>
              <X size={16} />
            </GalaxyIconButton>
          </header>
          <nav className="toc-list" aria-label="章节导航">
            {headings.length > 0 ? (
              headings.map((item, idx) => {
                const indent = Math.min(item.level - minHeadingLevel, 5);
                const active = activeHeadingPos === item.pos;
                return (
                  <button
                    key={`${item.pos}-${idx}`}
                    type="button"
                    className="toc-item"
                    data-indent={indent}
                    data-level={item.level}
                    data-active={active || undefined}
                    aria-current={active ? "location" : undefined}
                    title={`H${item.level} · ${item.text}`}
                    onClick={() => {
                      jumpToHeading(item.pos);
                      if (tocRef.current && getComputedStyle(tocRef.current).position === "fixed") {
                        setTocOpen(false);
                        editor?.commands.focus(undefined, { scrollIntoView: false });
                      }
                    }}
                  >
                    <span className="toc-marker" aria-hidden="true" />
                    <span className="toc-item-text">{item.text}</span>
                  </button>
                );
              })
            ) : (
              <p className="toc-empty">在正文中添加 H1–H6 标题后，这里会自动生成章节目录。</p>
            )}
          </nav>
        </div>
        {tocOpen && (
          <div
            className="toc-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="调整目录宽度"
            aria-valuemin={clampTocWidth(0)}
            aria-valuemax={clampTocWidth(Infinity)}
            aria-valuenow={tocWidth}
            tabIndex={0}
            title="拖动调整目录宽度，双击恢复默认"
            data-active={tocResizing || undefined}
            onPointerDown={event => {
              if (!tocRef.current) return;
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              tocGrab.current = tocRef.current.getBoundingClientRect().right - event.clientX;
              setTocResizing(true);
            }}
            onPointerMove={event => {
              if (!tocResizing || !tocRef.current) return;
              const left = tocRef.current.getBoundingClientRect().left;
              setTocWidth(clampTocWidth(event.clientX + tocGrab.current - left));
            }}
            onLostPointerCapture={() => setTocResizing(false)}
            onDoubleClick={() => setTocWidth(defaultTocWidth)}
            onKeyDown={event => {
              const step = event.key === "ArrowLeft" ? -16 : event.key === "ArrowRight" ? 16 : 0;
              if (!step) return;
              event.preventDefault();
              setTocWidth(clampTocWidth(tocWidth + step));
            }}
          />
        )}
      </aside>

      <section className="editor-pane" aria-label="笔记编辑器">
        <header className="editor-header">
          <div className="editor-header-start">
            <GalaxySurfaceButton
              type="button"
              className="toc-toggle"
              active={tocOpen}
              aria-expanded={tocOpen}
              onClick={() => setTocOpen(!tocOpen)}
            >
              <ListTree size={15} />目录
            </GalaxySurfaceButton>
            <GalaxySurfaceButton
              className="assistant-toggle"
              active={assistantOpen}
              aria-expanded={assistantOpen}
              onClick={() => setAssistantOpen(!assistantOpen)}
            >
              <Sparkles size={15} />AI 助手
            </GalaxySurfaceButton>
          </div>
          <div className="editor-actions">
            <GalaxySurfaceButton
              type="button"
              className="editor-more-toggle"
              active={moreActionsOpen}
              aria-controls="mnotes-editor-actions"
              aria-expanded={moreActionsOpen}
              onClick={() => {
                setMoreActionsOpen(!moreActionsOpen);
                if (moreActionsOpen) setExportMenuOpen(false);
              }}
            ><MoreHorizontal size={15} />更多</GalaxySurfaceButton>
            <ToolDisclosure className="editor-secondary-actions" id="mnotes-editor-actions" open={moreActionsOpen}>
              {folders.length > 0 && (
                <GalaxySelect
                  size="sm"
                  ariaLabel="所属文件夹"
                  icon={<FolderIcon size={14} />}
                  value={note.folderId ?? ""}
                  options={folderOptions}
                  onChange={value => onMove(value || null)}
                  className="folder-select-trigger"
                />
              )}
              <button
                ref={exportBtnRef}
                type="button"
                className="gx-btn gx-btn-surface export-trigger"
                aria-label="导出笔记"
                aria-expanded={exportMenuOpen}
                aria-haspopup="menu"
                disabled={Boolean(exporting)}
                onClick={() => setExportMenuOpen(v => !v)}
              >
                {exporting ? <RefreshCw size={14} className="gx-spin" /> : <Download size={15} />}
                <span>{exporting ? `正在导出 ${exporting.toUpperCase()}…` : "导出"}</span>
                <ChevronDown size={13} aria-hidden="true" />
              </button>
              <GalaxyIconButton type="button" aria-label="删除当前笔记" title="删除当前笔记" onClick={onDelete}>
                <Trash2 size={16} />
              </GalaxyIconButton>
            </ToolDisclosure>
          </div>
        </header>

        <div className="format-bar">
          <div className="format-scroll" role="toolbar" aria-label="正文格式">
            <GalaxySelect
              size="sm"
              ariaLabel="段落与标题层级"
              value={currentHeadingValue}
              options={headingOptions}
              disabled={!editor}
              onChange={applyHeadingOption}
              className="heading-level-select"
            />
            <ToolbarButton label="加粗" active={tools?.bold} disabled={!editor} onClick={() => editor?.chain().focus().toggleBold().run()}><Bold size={16} /></ToolbarButton>
            <ToolbarButton label="无序列表" active={tools?.unordered} disabled={!editor} onClick={() => editor?.chain().focus().toggleBulletList().run()}><List size={17} /></ToolbarButton>
            <GalaxySurfaceButton
              type="button" className="format-compact-toggle" active={formatGroup === "insert"}
              aria-controls="mnotes-insert-formats" aria-expanded={formatGroup === "insert"}
              disabled={!editor}
              onMouseDown={e => e.preventDefault()}
              onClick={() => {
                if (formatGroup === "insert") setTablePickerOpen(false);
                setFormatGroup(formatGroup === "insert" ? undefined : "insert");
              }}
            ><Plus size={15} />插入</GalaxySurfaceButton>
            <GalaxyIconButton
              type="button" className="format-compact-toggle" active={formatGroup === "extra"}
              aria-label="更多格式" title="更多格式" aria-controls="mnotes-extra-formats" aria-expanded={formatGroup === "extra"}
              disabled={!editor}
              onMouseDown={e => e.preventDefault()}
              onClick={() => {
                setTablePickerOpen(false);
                setFormatGroup(formatGroup === "extra" ? undefined : "extra");
              }}
            ><MoreHorizontal size={17} /></GalaxyIconButton>
            <ToolDisclosure className="format-group" id="mnotes-extra-formats" open={formatGroup === "extra"}>
              <ToolbarButton label="一级标题" active={tools?.h1} disabled={!editor} onClick={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}><Heading1 size={17} /></ToolbarButton>
              <ToolbarButton label="二级标题" active={tools?.h2} disabled={!editor} onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}><Heading2 size={17} /></ToolbarButton>
              <ToolbarButton label="斜体" active={tools?.italic} disabled={!editor} onClick={() => editor?.chain().focus().toggleItalic().run()}><Italic size={16} /></ToolbarButton>
              <ToolbarButton label="有序列表" active={tools?.ordered} disabled={!editor} onClick={() => editor?.chain().focus().toggleOrderedList().run()}><ListOrdered size={17} /></ToolbarButton>
              <ToolbarButton label="引用" active={tools?.quote} disabled={!editor} onClick={() => editor?.chain().focus().toggleBlockquote().run()}><QuoteIcon size={16} /></ToolbarButton>
              <NoteColorPicker color={tools?.color} disabled={!tools?.selected} onColor={color => applyColor("textColor", color)} />
              <NoteColorPicker background color={tools?.highlight} disabled={!tools?.selected} onColor={color => applyColor("highlight", color)} />
              <ToolbarButton label="Markdown 源码" disabled={!editor} onClick={() => {
                if (!editor) return;
                const value = noteBodyMarkdown(editor.getJSON());
                setMarkupEdit({ kind: "markdown", original: value, value });
              }}><Code2 size={16} /></ToolbarButton>
              <ToolbarButton label="撤销" disabled={!tools?.undo} onClick={() => editor?.chain().focus().undo().run()}><Undo2 size={16} /></ToolbarButton>
              <ToolbarButton label="重做" disabled={!tools?.redo} onClick={() => editor?.chain().focus().redo().run()}><Redo2 size={16} /></ToolbarButton>
            </ToolDisclosure>
            <ToolDisclosure className="format-group format-insert-group" id="mnotes-insert-formats" open={formatGroup === "insert"}>
              <button
                ref={tableBtnRef} type="button" title="插入表格" aria-label="插入表格"
                aria-expanded={tablePickerOpen} aria-pressed={tools?.table || tablePickerOpen}
                disabled={!editor} data-active={tools?.table || tablePickerOpen || undefined}
                className="gx-btn gx-icon-btn format-button" onMouseDown={e => e.preventDefault()}
                onClick={() => {
                  setHoverCell({ rows: 3, cols: 3 });
                  setTablePickerOpen(v => !v);
                }}
              ><Table2 size={16} /><span className="format-compact-label">表格</span></button>
              <ToolbarButton label="链接" active={tools?.link} disabled={!editor} onClick={openLinkModal}><Link2 size={17} /><span className="format-compact-label">链接</span></ToolbarButton>
              <ToolbarButton label="代码块" active={tools?.code} disabled={!editor} onClick={() => editor?.chain().focus().toggleCodeBlock().run()}><Braces size={16} /><span className="format-compact-label">代码块</span></ToolbarButton>
              <GalaxySelect<FormulaMode | "">
                size="sm" ariaLabel="插入公式" placeholder="公式" icon={<Sigma size={15} />}
                value="" options={formulaOptions} disabled={!editor || tools?.code}
                onChange={mode => {
                  if (mode) setMarkupEdit({ kind: "insertFormula", mode, value: "" });
                }}
              />
            </ToolDisclosure>
            {tools?.code && (
              <GalaxySelect
                size="sm" ariaLabel="代码语言" value={languageValue} options={languageOptions}
                onChange={next => editor?.chain().focus().updateAttributes("codeBlock", { language: next || null }).run()}
                className="code-language-select"
              />
            )}
          </div>

        </div>

        {tools?.table && editor && (
          <div className="table-edit-bar" role="toolbar" aria-label="表格操作">
            <span className="table-edit-label"><Table2 size={13} />表格操作</span>
            <button type="button" className="table-op-btn" onMouseDown={e => e.preventDefault()} onClick={() => editor.chain().focus().addRowBefore().run()}>
              上方插行
            </button>
            <button type="button" className="table-op-btn" onMouseDown={e => e.preventDefault()} onClick={() => editor.chain().focus().addRowAfter().run()}>
              下方插行
            </button>
            <span className="format-divider" />
            <button type="button" className="table-op-btn" onMouseDown={e => e.preventDefault()} onClick={() => editor.chain().focus().addColumnBefore().run()}>
              左侧插列
            </button>
            <button type="button" className="table-op-btn" onMouseDown={e => e.preventDefault()} onClick={() => editor.chain().focus().addColumnAfter().run()}>
              右侧插列
            </button>
            <span className="format-divider" />
            <button type="button" className="table-op-btn table-op-danger" onMouseDown={e => e.preventDefault()} onClick={() => editor.chain().focus().deleteRow().run()}>
              删除当前行
            </button>
            <button type="button" className="table-op-btn table-op-danger" onMouseDown={e => e.preventDefault()} onClick={() => editor.chain().focus().deleteColumn().run()}>
              删除当前列
            </button>
            <button type="button" className="table-op-btn table-op-danger" onMouseDown={e => e.preventDefault()} onClick={() => editor.chain().focus().deleteTable().run()}>
              删除表格
            </button>
          </div>
        )}

        {exportError && (
          <div className="editor-banner-error" role="alert">
            <CircleAlert size={15} />
            <span>{exportError}</span>
            <button type="button" aria-label="关闭错误提示" onClick={() => setExportError("")}><X size={14} /></button>
          </div>
        )}

        <div
          className="editor-scroll"
          ref={scrollRef}
          onScroll={() => {
            syncActiveHeading();
            refreshSelectionAnchor();
          }}
        >
          <div className="editor-stage">
            {ghost && (
              <div
                key={ghost.key}
                className="paper-ghost"
                aria-hidden="true"
                onAnimationEnd={() => setGhost(undefined)}
              >
                <div className={`note-title note-title-ghost ${ghost.title ? "" : "is-placeholder"}`.trim()}>
                  {ghost.title || "无标题笔记"}
                </div>
                <div className={`editor-content ${ghost.emptyBody ? "editor-empty" : ""}`.trim()}>
                  <div className="note-body" dangerouslySetInnerHTML={{ __html: ghost.bodyHtml }} />
                </div>
              </div>
            )}
            <article className="paper" data-note-id={note.id} data-note-ready={!!editor || undefined}>
              <GalaxyInput inline
                className="note-title"
                aria-label="笔记标题"
                placeholder="无标题笔记"
                maxLength={200}
                value={note.title}
                onChange={e => onChange({ title: e.target.value })}
              />
              <div
                className={`editor-content ${tools?.empty ? "editor-empty" : ""}`}
                onMouseDown={event => {
                  if (event.button === 0) {
                    pointerSelectingRef.current = true;
                    setSelectionAnchor(null);
                  }
                }}
              >
                <EditorContent editor={editor} onContextMenu={event => {
                  if (!editor) return;
                  event.preventDefault();
                  const point = { x: event.clientX, y: event.clientY };
                  const hit = editor.view.posAtCoords({ left: point.x, top: point.y });
                  const { from, to } = editor.state.selection;
                  if (hit && (hit.pos < from || hit.pos > to || from === to)) editor.commands.setTextSelection(hit.pos);
                  editor.view.focus();
                  setContext(point);
                }} />
                {context && editor && <ContextMenu point={context} close={() => setContext(undefined)}>
                  <ClipboardItems editable selected={!editor.state.selection.empty} close={() => setContext(undefined)}
                    paste={async () => {
                      const data = new DataTransfer();
                      for (const item of await navigator.clipboard.read()) for (const type of item.types)
                        if (type === "text/html" || type === "text/plain") data.setData(type, await (await item.getType(type)).text());
                      if (!data.types.length) throw new Error();
                      editor.view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
                    }} />
                  <div className="note-context-row">
                    <button aria-pressed={editor.isActive("bold")} onClick={() => { editor.chain().focus().toggleBold().run(); setContext(undefined); }}><b>加粗</b></button>
                    <button aria-pressed={editor.isActive("italic")} onClick={() => { editor.chain().focus().toggleItalic().run(); setContext(undefined); }}><i>斜体</i></button>
                    <NoteColorPicker color={tools?.color} disabled={!tools?.selected} onColor={c => { applyColor("textColor", c); setContext(undefined); }} />
                    <NoteColorPicker background color={tools?.highlight} disabled={!tools?.selected} onColor={c => { applyColor("highlight", c); setContext(undefined); }} />
                  </div>
                  {[
                    { title: "段落与列表", actions: [
                      ...headingOptions.map(({ label, value }) => ({ label, run: () => applyHeadingOption(value) })),
                      { label: "引用", run: () => editor.chain().focus().toggleBlockquote().run() },
                      { label: "无序列表", run: () => editor.chain().focus().toggleBulletList().run() },
                      { label: "有序列表", run: () => editor.chain().focus().toggleOrderedList().run() },
                      { label: "任务列表", run: () => editor.chain().focus().toggleTaskList().run() },
                    ] },
                    { title: "插入", actions: [
                      { label: "链接", run: openLinkModal }, { label: "表格", run: () => { tableAnchor.current = context; setTablePickerOpen(true); } },
                      { label: "代码块", run: () => editor.chain().focus().toggleCodeBlock().run() },
                      ...formulaOptions.map(({ label, value }) => ({ label, run: () => setMarkupEdit({ kind: "insertFormula", mode: value, value: "" }) })),
                    ] },
                    ...(editor.isActive("table") ? [{ title: "表格操作", actions: [
                      { label: "上方插行", run: () => editor.commands.addRowBefore() }, { label: "下方插行", run: () => editor.commands.addRowAfter() },
                      { label: "左侧插列", run: () => editor.commands.addColumnBefore() }, { label: "右侧插列", run: () => editor.commands.addColumnAfter() },
                      { label: "删除行", run: () => editor.commands.deleteRow() }, { label: "删除列", run: () => editor.commands.deleteColumn() },
                      { label: "删除表格", run: () => editor.commands.deleteTable() },
                    ] }] : []),
                    { title: "编辑", actions: [
                      { label: "撤销", run: () => editor.commands.undo() }, { label: "重做", run: () => editor.commands.redo() },
                      { label: "删除选区", run: () => editor.commands.deleteSelection() },
                    ] },
                  ].map(group => <details key={group.title}><summary>{group.title}</summary>
                    {group.actions.map(action => <button key={action.label} onClick={() => { action.run(); setContext(undefined); }}>{action.label}</button>)}
                  </details>)}
                </ContextMenu>}
              </div>
            </article>
          </div>
        </div>
        <footer className="editor-footer" aria-label="笔记信息">
          <div className="save-state" data-state={saveStatus} role="status">
            {saveStatus === "saved" ? <Check size={15} /> : saveStatus === "error" || saveStatus === "conflict" ? <CircleAlert size={15} /> : <Cloud size={15} />}
            <span>{saveStatus === "error" && saveError ? saveError : labels[saveStatus]}</span>
            {saveStatus === "error" && <button className="text-button" onClick={onRetry}>重试</button>}
          </div>
          {switching && <span className="note-switch-status" role="status">正在切换笔记…</span>}
          <span>{(tools?.words ?? 0).toLocaleString("zh-CN")} 字</span>
          <time dateTime={new Date(note.updatedAt).toISOString()}>修改于 {stamp.format(note.updatedAt)}</time>
        </footer>
      </section>

      {selectionAnchor && !context && !linkModal && !tablePickerOpen && !exportMenuOpen && typeof document !== "undefined" && createPortal(
        <div className="ask-selection"
          ref={askPopupRef}
          data-above={selectionAnchor.placeAbove || undefined}
          style={{ top: selectionAnchor.top, left: selectionAnchor.left }}
          onPointerDown={event => {
            if (event.target instanceof Element && event.target.closest("button")) event.preventDefault();
          }}
          onKeyDown={event => {
            if (event.key !== "Escape" || !askMenu) return;
            setAskMenu(undefined);
            askPopupRef.current?.querySelector("button")?.focus({ preventScroll: true });
          }}
        >
          <GalaxySurfaceButton type="button" glass aria-expanded={!!askMenu} onClick={event => {
            if (askMenu) {
              setAskMenu(undefined);
            } else if (editor) {
              const { from, to } = editor.state.selection;
              askRangeRef.current = { from, to, original: editor.state.doc.slice(from, to) };
              focusAskMenuRef.current = event.detail === 0;
              setAskError("");
              setAskMenu("actions");
            }
          }}>
            <Sparkles size={14} />问 AI<ChevronDown size={13} />
          </GalaxySurfaceButton>
          {askMenu && (
            <div className="gx-select-menu ask-selection-menu" ref={askMenuRef} role="group" aria-label={askMenu === "languages" ? "目标语言" : "问 AI 快捷操作"}>
              {askMenu === "actions" ? <>
                <button type="button" onClick={() => ask()}>自由提问</button>
                <button type="button" onClick={() => ask({ kind: "polish" })}>润色</button>
                <button type="button" onClick={event => {
                  focusAskMenuRef.current = event.detail === 0;
                  setAskError("");
                  setAskMenu("languages");
                }}>翻译 <ChevronDown size={12} /></button>
              </> : translationLanguages.map(language => (
                <button type="button" key={language} onClick={() => ask({ kind: "translate", language })}>{language}</button>
              ))}
              {askError && <p role="alert" className="inline-error">{askError}</p>}
            </div>
          )}
        </div>,
        document.body,
      )}

      {tablePickerOpen && tablePopoverPos && typeof document !== "undefined" && createPortal(
        <div
          ref={tablePopoverRef}
          role="dialog"
          aria-label="插入表格设置"
          className="gx-select-menu table-picker-popover"
          style={{ top: tablePopoverPos.top, left: tablePopoverPos.left }}
        >
          <div className="table-picker-head">
            <strong>选择表格大小</strong>
            <span>{hoverCell.rows} 行 × {hoverCell.cols} 列</span>
          </div>
          <div className="table-picker-grid" role="grid" aria-label="表格行列网格">
            {Array.from({ length: gridSide }, (_, rIdx) => {
              const r = rIdx + 1;
              return Array.from({ length: gridSide }, (__, cIdx) => {
                const c = cIdx + 1;
                const active = r <= hoverCell.rows && c <= hoverCell.cols;
                return (
                  <button
                    key={`${r}x${c}`}
                    type="button"
                    aria-label={`插入 ${r} 行 ${c} 列表格`}
                    data-active={active || undefined}
                    className="table-grid-cell"
                    onMouseEnter={() => {
                      setHoverCell({ rows: r, cols: c });
                      setCustomRows(String(r));
                      setCustomCols(String(c));
                    }}
                    onMouseDown={e => e.preventDefault()}
                    onClick={() => insertCustomTable(r, c)}
                  />
                );
              });
            })}
          </div>
          <label className="table-header-toggle">
            <GalaxyCheckbox checked={withHeader} onChange={event => setWithHeader(event.target.checked)} />
            <span>包含表头行</span>
          </label>
          <form
            className="table-custom-form"
            onSubmit={event => {
              event.preventDefault();
              insertCustomTable(Number(customRows), Number(customCols));
            }}
          >
            <label>
              <span>行</span>
              <GalaxyInput type="number" aria-label="自定义行数" min={1} max={30} value={customRows} onChange={event => setCustomRows(event.target.value)} />
            </label>
            <label>
              <span>列</span>
              <GalaxyInput type="number" aria-label="自定义列数" min={1} max={16} value={customCols} onChange={event => setCustomCols(event.target.value)} />
            </label>
            <GalaxyPrimaryButton type="submit" className="table-custom-submit">插入</GalaxyPrimaryButton>
          </form>
        </div>,
        document.body,
      )}

      {exportMenuOpen && exportMenuPos && typeof document !== "undefined" && createPortal(
        <div
          ref={exportMenuRef}
          role="menu"
          aria-label="导出格式菜单"
          className="gx-select-menu export-menu"
          style={{ top: exportMenuPos.top, left: exportMenuPos.left }}
        >
          <button type="button" role="menuitem" className="gx-select-option" onClick={() => void handleExport("docx")}>
            <span className="export-option-row">
              <FileText size={15} />
              <span className="gx-select-option-text">
                <span>导出为 Word (.docx)</span>
                <small>保留标题、表格与样式，支持后续编辑</small>
              </span>
            </span>
          </button>
          <button type="button" role="menuitem" className="gx-select-option" onClick={() => void handleExport("pdf")}>
            <span className="export-option-row">
              <FileSpreadsheet size={15} />
              <span className="gx-select-option-text">
                <span>导出为 PDF (.pdf)</span>
                <small>A4 排版分页，完整保留中文与代码表格</small>
              </span>
            </span>
          </button>
          <button type="button" role="menuitem" className="gx-select-option" onClick={() => void handleExport("md")}>
            <span className="export-option-row">
              <Braces size={15} />
              <span className="gx-select-option-text">
                <span>导出为 Markdown (.md)</span>
                <small>含内嵌图片时打包为 ZIP</small>
              </span>
            </span>
          </button>
        </div>,
        document.body,
      )}

      {linkModal && (
        <GalaxyGlassModal
          title="插入链接"
          subtitle="按住 Ctrl 点击正文链接可在新标签页打开"
          onClose={closeLinkModal}
          footer={
            <>
              {linkModal.hasExisting && (
                <GalaxySurfaceButton type="button" className="gx-btn-danger-subtle" onClick={removeLink}>
                  <Trash2 size={14} />移除链接
                </GalaxySurfaceButton>
              )}
              <GalaxySurfaceButton type="button" onClick={closeLinkModal}>取消</GalaxySurfaceButton>
              <GalaxyPrimaryButton type="submit" form="mnotes-link-form">确认</GalaxyPrimaryButton>
            </>
          }
        >
          <form id="mnotes-link-form" className="gx-modal-form" onSubmit={submitLink}>
            <GalaxyField label="链接文字">
              <GalaxyInput value={linkModal.text} placeholder="例如：参考文档"
                autoFocus={!linkModal.text}
                onChange={event => setLinkModal({ ...linkModal, text: event.target.value })} />
            </GalaxyField>
            <GalaxyField label="链接地址">
              <GalaxyInput placeholder="https://example.com" value={linkModal.value} autoFocus={!!linkModal.text}
                onChange={event => {
                  setLinkModal({ ...linkModal, value: event.target.value });
                  if (linkError) setLinkError("");
                }} />
            </GalaxyField>
            {linkError && <p className="inline-error" role="alert">{linkError}</p>}
          </form>
        </GalaxyGlassModal>
      )}
      {markupEdit && (
        <GalaxyGlassModal title={markupEdit.kind === "insertFormula" ? (markupEdit.mode === "inline" ? "插入行内公式" : "插入公式块") :
          markupEdit.kind === "formula" ? "编辑公式" : "Markdown 源码"}
          onClose={() => setMarkupEdit(undefined)}
          footer={<>
            <GalaxySurfaceButton type="button" onClick={() => setMarkupEdit(undefined)}>取消</GalaxySurfaceButton>
            <GalaxyPrimaryButton type="submit" form="mnotes-edit-markup"
              disabled={markupEdit.kind !== "markdown" && !markupEdit.value.trim()}>
              {markupEdit.kind === "insertFormula" ? "插入" : "应用"}
            </GalaxyPrimaryButton>
          </>}>
          <form id="mnotes-edit-markup" className="gx-modal-form" onSubmit={saveMarkup}>
            <GalaxyTextarea className="note-markup-source" aria-label={markupEdit.kind === "markdown" ? "Markdown 源码" : "LaTeX 源码"}
              value={markupEdit.value} rows={markupEdit.kind === "markdown" ? 14 : 4} autoFocus
              placeholder={markupEdit.kind === "insertFormula" ? "\\frac{a}{b}" : undefined}
              onChange={event => setMarkupEdit({ ...markupEdit, value: event.target.value })} />
          </form>
        </GalaxyGlassModal>
      )}
      <Assistant
        id={note.id}
        open={assistantOpen}
        quote={quote}
        selectionRequest={selectionRequest}
        isNoteCurrent={isNoteCurrent}
        onClose={() => setAssistantOpen(false)}
        onClearQuote={() => {
          marks.current.quote = undefined;
          persist();
          setQuote(undefined);
        }}
        onInsert={(content, sources) => (editor ? insertAnswer(editor, marks.current.caret, content, sources) : false)}
        onAppend={editor ? (content, sources) => !editor.isDestroyed &&
          insertAnswer(editor, editor.state.doc.content.size, content, sources, true) : undefined}
        canReplace={key => replacements.current.has(key) && isNoteCurrent() !== false}
        onReplace={(key, value) => {
          const range = replacements.current.get(key);
          if (!editor || !range || isNoteCurrent() === false ||
              !editor.state.doc.slice(range.from, range.to).eq(range.original)) return false;
          if (!replaceAnswer(editor, range.from, range.to, value)) return false;
          replacements.current.delete(key);
          return true;
        }}
      />
    </>
  );
}
