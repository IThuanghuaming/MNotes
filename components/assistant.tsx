"use client";

import { ArrowDown, ArrowDownToLine, ArrowUp, BookOpenText, Check, Copy, Globe, Paperclip, Pencil, Sparkles, Square, X } from "lucide-react";
import { ContextMenu, ClipboardItems, type MenuPoint } from "./context-menu";
import Link from "next/link";
import { type CSSProperties, memo, type FormEvent, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  GalaxyGlassModal,
  GalaxyIconButton,
  GalaxyPrimaryButton,
  GalaxySegmented,
  GalaxyStatusLoader,
  GalaxySurfaceButton,
  GalaxyTextarea,
} from "@/components/galaxy-ui";
import { assistLimits, exceedsTranslationLimit, translationLimitMessage, attachmentMime, attachmentTypes, type AssistEvent, type AttachmentInfo, type SelectionRequest, type Source, type Turn, type WebStatus, type WriteMode } from "@/lib/assist";
import { markdown } from "@/lib/markdown";

export type Quote = { key: string; text: string };
type ChatTurn = Turn & { id: string; sources: Source[]; files?: AttachmentInfo[]; web?: WebStatus[]; selection?: string; interrupted?: boolean; written?: boolean };
type Session = { prompt: string; history: ChatTurn[] };
type LegacyTurn = Omit<ChatTurn, "id" | "sources"> & { id?: string; source?: Source; sources?: Source[] };
type Phase = "idle" | "sending" | "generating";
type DraftFile = AttachmentInfo & { id: string; size: number; url: string };
type Insertion = (content: string | DocumentFragment, sources: Source[]) => boolean;
type RequestState = { controller: AbortController; prompt: string; quick: boolean };
type ConversationState = {
  session: Session; pending?: ChatTurn; phase: Phase; files: DraftFile[];
  readingFiles: boolean; fileError: string; error: string; notice: string;
};
const phases: Record<Exclude<Phase, "idle">, string> = {
  sending: "正在发送…", generating: "正在生成…",
};
const assistantWidthKey = "mnotes:assistant-width";
const writeModeKey = "mnotes:assistant-write-mode";
const defaultAssistantWidth = 384;
const clampAssistantWidth = (value: number) => Math.round(Math.min(Math.max(value, 300), 640));

function loadSession(id: string): Session {
  try {
    const data = JSON.parse(sessionStorage.getItem("mnotes:ai:" + id) ?? "null") as {
      prompt?: string; url?: string; history?: LegacyTurn[];
      result?: { text: string; ready: boolean };
    } | null;
    const history = (data?.history ?? []).map((turn, index) => ({
      ...turn,
      id: turn.id ?? "legacy-" + index,
      sources: turn.sources ?? (turn.source ? [turn.source] : []),
    }));
    const latest = history.at(-1);
    if (latest && data?.result?.ready) {
      latest.answer = data.result.text;
    }
    return {
      prompt: [data?.prompt, data?.url].filter(Boolean).join("\n"),
      history,
    };
  } catch {
    return { prompt: "", history: [] };
  }
}

const emptyConversation: ConversationState = {
  session: { prompt: "", history: [] }, phase: "idle", files: [],
  readingFiles: false, fileError: "", error: "", notice: "",
};

async function storeTurn(id: string, turn: ChatTurn, legacy = false) {
  const response = await fetch("/api/notes/" + id + "/chat" + (legacy ? "?legacy" : ""), {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(turn),
  });
  if (!response.ok) throw new Error("对话保存失败，请重试。");
}

function createConversation(id?: string) {
  let state = id ? { ...emptyConversation, session: loadSession(id) } : emptyConversation;
  let legacyHistory = state.session.history;
  const dirty = new Map<string, ChatTurn>();
  let saving: Promise<boolean> | undefined;
  function flush(): Promise<boolean> {
    if (saving) return saving;
    saving = (async () => {
      for (const [key, turn] of dirty) {
        await storeTurn(id!, turn);
        if (dirty.get(key) === turn) dirty.delete(key);
        else { const latest = dirty.get(key)!; dirty.delete(key); dirty.set(key, latest); }
      }
      return true;
    })().catch(() => false).finally(() => { saving = undefined; });
    return saving;
  }
  const listeners = new Set<() => void>();
  return {
    flush,
    clearLegacy() { legacyHistory = []; },
    save(turn: ChatTurn) { dirty.set(turn.id, { ...turn }); return flush(); },
    request: { current: null as RequestState | null },
    append: undefined as Insertion | undefined,
    deferred: undefined as { turn: ChatTurn; stillCurrent: () => boolean } | undefined,
    snapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    set(patch: Partial<ConversationState>) {
      state = { ...state, ...patch };
      if (id && (patch.session || patch.phase === "idle")) {
        try {
          const prompt = state.session.prompt ||
            (state.phase !== "idle" && !state.pending?.selection ? state.pending?.prompt ?? "" : "");
          sessionStorage.setItem("mnotes:ai:" + id, JSON.stringify({ prompt, history: legacyHistory }));
        } catch {}
      }
      for (const listener of listeners) listener();
    },
  };
}

const serverConversation = createConversation();
const conversations = new Map<string, ReturnType<typeof createConversation>>();
function conversationFor(id: string) {
  if (typeof window === "undefined") return serverConversation;
  const existing = conversations.get(id);
  if (existing) return existing;
  const conversation = createConversation(id);
  conversations.set(id, conversation);
  return conversation;
}

export async function flushConversations() {
  const results = await Promise.all([...conversations.values()].map(item => item.flush()));
  return results.every(Boolean);
}

export function discardConversation(id: string) {
  const conversation = conversations.get(id);
  conversation?.request.current?.controller.abort();
  if (conversation) conversation.request.current = null;
  conversations.delete(id);
}

async function readEvents(response: Response, receive: (event: AssistEvent) => void) {
  if (!response.body) throw new Error("Missing response body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      pending += decoder.decode(chunk.value, { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) if (line) receive(JSON.parse(line));
    }
    const tail = (pending + decoder.decode()).trim();
    if (tail) receive(JSON.parse(tail));
  } finally {
    reader.releaseLock();
  }
}

const RichMessage = memo(function RichMessage({ value }: { value: string }) {
  return <div className="chat-rich" data-message-body
    dangerouslySetInnerHTML={{ __html: markdown.render(value) }} />;
});

function copySelection(root: HTMLElement, range: Range) {
  const contents = range.cloneContents();
  let node: Node | null = range.commonAncestorContainer;
  if (node.nodeType !== Node.ELEMENT_NODE) node = node.parentElement;
  for (; node && node !== root; node = node.parentElement) {
    const wrapper = node.cloneNode(false);
    wrapper.appendChild(contents);
    contents.append(wrapper);
  }
  return contents;
}

export function Assistant({ id, open, quote, onClearQuote, onClose, onInsert, onAppend, isNoteCurrent, selectionRequest, onReplace, canReplace }: {
  id: string;
  open: boolean;
  quote?: Quote;
  onClearQuote: () => void;
  onClose: () => void;
  onInsert: Insertion;
  onAppend?: Insertion;
  isNoteCurrent: (since?: number) => number | false;
  selectionRequest?: SelectionRequest;
  onReplace: (key: string, value: string) => boolean;
  canReplace: (key: string) => boolean;
}) {
  const conversation = conversationFor(id);
  const { session, pending, phase, files, fileError, readingFiles, error, notice } =
    useSyncExternalStore(conversation.subscribe, conversation.snapshot, serverConversation.snapshot);
  const [menu, setMenu] = useState<(MenuPoint & { selected: boolean; editable: boolean; answer?: string })>();
  const [before, setBefore] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    setLoaded(false);
    void (async () => {
      const legacy = loadSession(id).history;
      for (const turn of legacy) await storeTurn(id, turn, true);
      const response = await fetch("/api/notes/" + id + "/chat");
      if (!response.ok) throw new Error();
      const page = await response.json();
      if (!active) return;
      conversation.clearLegacy();
      conversation.set({ session: { ...conversation.snapshot().session, history: page.history }, error: "" });
      setBefore(page.before);
      setLoaded(true);
    })().catch(() => { if (active) conversation.set({ error: "历史记录读取失败，请重试。" }); });
    return () => { active = false; };
  }, [conversation, id, reload]);
  const setError = (error: string) => conversation.set({ error });
  const setNotice = (notice: string) => conversation.set({ notice });
  const setFileError = (fileError: string) => conversation.set({ fileError });
  const setFiles = (update: (files: DraftFile[]) => DraftFile[]) =>
    conversation.set({ files: update(conversation.snapshot().files) });
  const [writeMode, setWriteMode] = useState<WriteMode>(() => {
    try { if (localStorage.getItem(writeModeKey) === "auto") return "auto"; } catch {}
    return "manual";
  });
  const [configured, setConfigured] = useState<boolean>();
  const fileInput = useRef<HTMLInputElement>(null);
  const seenSelection = useRef("");
  const [editing, setEditing] = useState<{ id: string; text: string }>();
  const [selectionId, setSelectionId] = useState<string>();
  const [atBottom, setAtBottom] = useState(true);
  const [width, setWidth] = useState(() => {
    try {
      const stored = Number(localStorage.getItem(assistantWidthKey));
      if (stored) return clampAssistantWidth(stored);
    } catch {}
    return defaultAssistantWidth;
  });
  const [resizing, setResizing] = useState(false);
  const [ready, setReady] = useState(false);
  const grab = useRef(0);
  const panelRef = useRef<HTMLElement>(null);
  const current = conversation.request;
  const mounted = useRef(false);
  const promptInput = useRef<HTMLTextAreaElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const selected = useRef<{ id: string; fragment: DocumentFragment }>(null);
  const running = phase !== "idle";

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    conversation.append = onAppend;
    const deferred = conversation.deferred;
    if (onAppend && deferred) {
      conversation.deferred = undefined;
      const written = deferred.stillCurrent() && onAppend(deferred.turn.answer, deferred.turn.sources);
      void conversation.save({ ...deferred.turn, written }).then(ok => { if (!ok) conversation.set({ error: "对话保存失败，请重试保存。" }); });
      const session = conversation.snapshot().session;
      conversation.set({
        session: { ...session, history: session.history.map(turn => turn.id === deferred.turn.id ? { ...turn, written } : turn) },
        notice: written ? "已追加到笔记，正在自动保存。" : "本轮等待手动插入。",
      });
    }
    return () => { conversation.append = undefined; };
  }, [conversation, onAppend]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    fetch("/api/settings/models", { signal: controller.signal, cache: "no-store" })
      .then(response => { if (response.ok) return response.json(); })
      .then(data => { if (data && !controller.signal.aborted) setConfigured(Boolean(data.active)); })
      .catch(() => {});
    return () => controller.abort();
  }, [open]);

  useEffect(() => {
    if (!loaded || !selectionRequest || seenSelection.current === selectionRequest.key) return;
    seenSelection.current = selectionRequest.key;
    if (current.current) setNotice("请等待当前请求结束，或先取消生成。");
    else void submit(selectionRequest);
  }, [selectionRequest, loaded]);

  useEffect(() => {
    if (!ready || resizing) return;
    try { localStorage.setItem(assistantWidthKey, String(width)); } catch {}
  }, [ready, resizing, width]);

  useEffect(() => {
    if (open && quote?.key) promptInput.current?.focus();
  }, [open, quote?.key]);

  useEffect(() => {
    if (!open) return;
    function updateSelection() {
      const selection = window.getSelection();
      const root = scroll.current;
      selected.current = null;
      if (root && selection?.rangeCount && !selection.isCollapsed && selection.toString().trim()) {
        const range = selection.getRangeAt(0);
        const start = range.startContainer;
        const element = start instanceof Element ? start : start.parentElement;
        const parent = element?.closest<HTMLElement>("[data-message-body]");
        const message = parent?.closest<HTMLElement>("[data-ready-message]");
        if (parent && message?.dataset.readyMessage && root.contains(message) && parent.contains(range.endContainer)) {
          selected.current = { id: message.dataset.readyMessage, fragment: copySelection(parent, range) };
        }
      }
      setSelectionId(selected.current?.id);
    }
    document.addEventListener("selectionchange", updateSelection);
    return () => {
      document.removeEventListener("selectionchange", updateSelection);
      selected.current = null;
      setSelectionId(undefined);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (open && follow.current && scroll.current && !selected.current) {
      scroll.current.scrollTop = scroll.current.scrollHeight;
    }
  }, [open, session.history, pending, phase]);

  function update(patch: Partial<Session>) {
    conversation.set({ session: { ...conversation.snapshot().session, ...patch } });
  }

  function cancel() {
    const request = current.current;
    if (!request) return;
    request.controller.abort();
    current.current = null;
    if (!request.quick) update({ prompt: request.prompt });
    conversation.set({ phase: "idle" });
    setNotice("已取消，可以重新发送。");
    requestAnimationFrame(() => promptInput.current?.focus());
  }

  async function addFiles(items: File[]) {
    if (!items.length || conversation.snapshot().readingFiles || current.current) return;
    setFileError("");
    const count = files.length + items.length;
    const bytes = files.reduce((sum, item) => sum + item.size, 0) + items.reduce((sum, item) => sum + item.size, 0);
    const invalid = items.find(item => !attachmentMime(item.name) || item.name.length > 255 || !item.size);
    if (invalid || count > assistLimits.files || bytes > assistLimits.totalBytes || items.some(item => item.size > assistLimits.fileBytes)) {
      setFileError(invalid ? `「${invalid.name}」为空或不支持此文件类型。` : "最多 4 个附件，单个 5 MiB，合计 10 MiB。");
      return;
    }
    conversation.set({ readingFiles: true });
    try {
      const next = await Promise.all(items.map(item => new Promise<DraftFile>((resolve, reject) => {
        const reader = new FileReader();
        const mime = attachmentMime(item.name)!;
        reader.onerror = reject;
        reader.onload = () => resolve({
          id: crypto.randomUUID(), size: item.size, name: item.name, mime,
          url: "data:" + mime + ";base64," + String(reader.result).split(",")[1],
        });
        reader.readAsDataURL(item);
      })));
      setFiles(previous => [...previous, ...next]);
    } catch {
      setFileError("读取附件失败，请重新选择。");
    } finally {
      conversation.set({ readingFiles: false });
    }
  }

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submit();
  }

  async function submit(action?: SelectionRequest) {
    if (!loaded) return;
    if (action?.kind === "translate" && exceedsTranslationLimit(action.text)) {
      setError(translationLimitMessage);
      return;
    }
    const prompt = action ? action.kind === "polish" ? "润色" : "翻译成" + action.language : session.prompt.trim();
    const draftFiles = action ? [] : files;
    if ((!prompt && !draftFiles.length) || current.current || !action && conversation.snapshot().readingFiles) return;
    const origin = isNoteCurrent();
    if (origin === false) return;
    const auto = !action && writeMode === "auto";
    const controller = new AbortController();
    const request = { controller, prompt, quick: !!action };
    current.current = request;
    const isCurrent = () => current.current === request && !controller.signal.aborted;
    const turn: ChatTurn = {
      prompt, answer: "", quote: action?.text ?? quote?.text, sources: [], id: crypto.randomUUID(),
      files: draftFiles.map(({ name, mime }) => ({ name, mime })), selection: action?.key,
    };
    let done = false;
    let failed = false;
    follow.current = true;
    setAtBottom(true);
    conversation.set({ error: "", notice: "", pending: turn, phase: "sending" });
    if (!action) update({ prompt: "" });

    function fail(message: string) {
      failed = true;
      setError(message);
      if (!action) update({ prompt });
    }

    try {
      if (!await conversation.save({ ...turn, interrupted: true })) throw new Error("对话写入失败");
      if (!isCurrent()) return;
      const response = await fetch("/api/ai/assist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          noteId: id, turnId: turn.id, prompt, quote: turn.quote ?? "", history: session.history.filter(item => !item.interrupted).slice(-assistLimits.turns),
          action: action?.kind, language: action?.kind === "translate" ? action.language : undefined,
          attachments: draftFiles.map(file => ({ name: file.name, data: file.url.split(",")[1] })),
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const data = await response.json();
        if (isCurrent()) {
          if (response.status === 503 && mounted.current) setConfigured(false);
          fail(data.error || "请求失败，可以重新发送。");
        }
        return;
      }
      await readEvents(response, message => {
        if (!isCurrent() || done || failed) return;
        switch (message.type) {
          case "generating":
            conversation.set({ phase: message.type });
            break;
          case "source":
            turn.sources = [...turn.sources, message.source];
            conversation.set({ pending: { ...turn } });
            break;
          case "web":
            turn.web = message.items;
            conversation.set({ pending: { ...turn } });
            break;
          case "delta":
            turn.answer += message.text;
            conversation.set({ pending: { ...turn } });
            break;
          case "done":
            done = true;
            break;
          case "error":
            fail(message.message);
            break;
        }
      });
      if (isCurrent() && !failed) {
        if (done && turn.answer.trim()) {
          const stillCurrent = () => isNoteCurrent(origin) !== false;
          if (auto) {
            if (!stillCurrent() || turn.web?.some(item => item.status !== "read")) {
              setNotice("本轮等待手动插入。");
            } else if (!conversation.append) {
              conversation.deferred = { turn, stillCurrent };
            } else if (conversation.append(turn.answer, turn.sources)) {
              turn.written = true;
              setNotice("已追加到笔记，正在自动保存。");
            } else {
              setNotice("本轮等待手动插入。");
            }
          }
          const saved = await conversation.save(turn);
          if (!isCurrent()) return;
          if (!saved) setError("对话保存失败，请重试保存。");
          update({ history: [...conversation.snapshot().session.history.filter(item => item.id !== turn.id), turn] });
          conversation.set({ pending: undefined, ...(action ? {} : { files: [] }) });
        } else {
          fail("生成连接已中断，可以重新发送。");
        }
      }
    } catch {
      if (isCurrent() && !failed) fail("无法连接 AI 助手，可以重新发送。");
    } finally {
      if (isCurrent()) {
        current.current = null;
        conversation.set({ phase: "idle" });
        if (mounted.current) {
          if (document.activeElement === document.body) requestAnimationFrame(() => promptInput.current?.focus());
        }
      }
    }
  }

  function insert(content: string | DocumentFragment, sources: Source[]) {
    if (onInsert(content, sources)) {
      setNotice("已插入笔记");
      setSelectionId(undefined);
      selected.current = null;
    }
  }

  function controls(value: string, sources: Source[], edit?: () => void) {
    return (
      <div className="chat-message-actions">
        <GalaxySurfaceButton type="button" className="chat-action" onClick={() => insert(value, sources)}>
          <ArrowDownToLine size={14} />插入笔记
        </GalaxySurfaceButton>
        {edit && (
          <GalaxyIconButton type="button" className="chat-edit-trigger" aria-label="编辑回复" title="编辑回复" onClick={edit}>
            <Pencil size={13} />
          </GalaxyIconButton>
        )}
      </div>
    );
  }

  function renderTurn(turn: ChatTurn, ready: boolean) {
    const userId = turn.id + "-user";
    const answerId = turn.id + "-answer";
    const edit = editing?.id === turn.id ? editing : undefined;
    return (
      <div className="chat-turn" data-turn={turn.id} key={turn.id}>
        <article className="chat-user" aria-label="你的消息" data-ready-message={ready && !turn.selection ? userId : undefined}>
          {turn.interrupted && <p className="chat-write-status">本轮已中断，可重新提问。</p>}
          {turn.quote && <blockquote className="chat-quote">{turn.quote}</blockquote>}
          <p data-message-body>{turn.prompt}</p>
          {!!turn.files?.length && <ul className="chat-attachments" aria-label="已发送附件">
            {turn.files.map((file, index) => <li key={index}><Paperclip size={13} />{file.name}</li>)}
          </ul>}
          {ready && turn.prompt && !turn.selection && controls(turn.prompt.replace(/\n/g, "  \n"), [])}
        </article>
        {!turn.interrupted && (ready || turn.answer || turn.sources.length > 0 || turn.web?.length || running) && (
          <article className="chat-reply" aria-label="AI 回复"
            data-ready-message={ready && !edit && !turn.selection && !turn.written ? answerId : undefined}>
            <header className="chat-byline">
              <span className="chat-avatar"><Sparkles size={13} /></span>
              <strong>AI 助手</strong>
            </header>
            {turn.answer && <RichMessage value={turn.answer} />}
            {!!turn.web?.length && <ul className="chat-web-status" aria-label="网址读取状态">
              {turn.web.map(({ url, status }) => <li key={url}>
                {status === "read" ? "已读取" : status === "unsupported" ? "当前接口不支持读取网址" : "网址读取失败或服务未确认读取"}
                <span>{url}</span>
              </li>)}
            </ul>}
            {!!turn.sources.length && (
              <div className="chat-sources">
                {turn.sources.map(source => (
                  <a
                    key={source.url}
                    className="source-link"
                    href={source.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={source.title}
                  >
                    <Globe size={13} />
                    <span>{source.title}{source.manual ? "（手贴原文）" : ""}</span>
                  </a>
                ))}
              </div>
            )}
            {ready && !edit && !turn.selection && !turn.written &&
              controls(turn.answer, turn.sources, () => setEditing({ id: turn.id, text: turn.answer }))}
            {ready && turn.written && <p className="chat-write-status">已追加到笔记</p>}
            {ready && turn.selection && (
              <div className="chat-message-actions">
                <GalaxySurfaceButton type="button" className="chat-action" disabled={!canReplace(turn.selection)}
                  onClick={() => {
                    setNotice(onReplace(turn.selection!, turn.answer) ? "已替换选中内容。" : "原选区已失效，可复制结果。");
                  }}>
                  <ArrowDownToLine size={14} />替换选中内容
                </GalaxySurfaceButton>
                <GalaxySurfaceButton type="button" className="chat-action" onClick={() => {
                  void navigator.clipboard.writeText(turn.answer).then(
                    () => setNotice("已复制。"), () => setNotice("复制失败，可手动选取回复文字。"),
                  );
                }}><Copy size={14} />复制</GalaxySurfaceButton>
                {!canReplace(turn.selection) && <span className="chat-write-status">原选区已失效</span>}
              </div>
            )}
            {!ready && running && <GalaxyStatusLoader label={phases[phase as Exclude<Phase, "idle">]} />}
            {edit && (
              <GalaxyGlassModal
                title="编辑 AI 回复"
                subtitle="支持调整 Markdown 标题、列表或代码块，保存后可按块插入笔记光标处"
                onClose={() => setEditing(undefined)}
                footer={
                  <>
                    <GalaxySurfaceButton type="button" onClick={() => setEditing(undefined)}>取消编辑</GalaxySurfaceButton>
                    <GalaxyPrimaryButton
                      type="button"
                      disabled={!edit.text.trim()}
                      onClick={() => {
                        void conversation.save({ ...turn, answer: edit.text }).then(ok => { if (!ok) setError("对话保存失败，请重试保存。"); });
                        update({ history: conversation.snapshot().session.history.map(item =>
                          item.id === turn.id ? { ...item, answer: edit.text } : item) });
                        setEditing(undefined);
                      }}
                    >
                      <Check size={14} />保存编辑
                    </GalaxyPrimaryButton>
                  </>
                }
              >
                <GalaxyTextarea
                  className="gx-modal-textarea"
                  aria-label="编辑回复正文"
                  value={edit.text}
                  maxLength={assistLimits.answer}
                  onChange={event => setEditing({ ...edit, text: event.target.value })}
                  autoFocus
                />
              </GalaxyGlassModal>
            )}
          </article>
        )}
      </div>
    );
  }

  return (
    <>
      <div className="assistant-backdrop" data-open={open} aria-hidden="true" onClick={onClose} />
      <aside onContextMenu={event => {
        if (!window.mnotesDesktop) return;
        const target = event.target as HTMLElement;
        const input = target.closest("textarea");
        const article = target.closest("article");
        if ((!input && !article) || input?.disabled) return;
        event.preventDefault();
        if (input) input.focus();
        const answer = article?.classList.contains("chat-reply")
          ? session.history.find(turn => turn.id === article.closest<HTMLElement>(".chat-turn")?.dataset.turn)?.answer : undefined;
        setMenu({ x: event.clientX, y: event.clientY, editable: !!input,
          selected: input ? input.selectionStart !== input.selectionEnd : !!window.getSelection()?.toString(), answer });
      }}
        ref={panelRef}
        className="assistant"
        aria-label="AI 助手"
        data-open={open}
        data-ready={ready || undefined}
        data-resizing={resizing || undefined}
        aria-hidden={!open}
        inert={!open}
        style={{ "--assistant-width": width + "px" } as CSSProperties}
      >
        {open && (
          <div
            className="assistant-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="调整 AI 助手宽度"
            aria-valuemin={clampAssistantWidth(0)}
            aria-valuemax={clampAssistantWidth(Infinity)}
            aria-valuenow={width}
            tabIndex={0}
            title="拖动调整宽度，双击恢复默认"
            data-active={resizing || undefined}
            onPointerDown={event => {
              if (!panelRef.current) return;
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              grab.current = event.clientX - panelRef.current.getBoundingClientRect().left;
              setResizing(true);
            }}
            onPointerMove={event => {
              if (!resizing || !panelRef.current) return;
              const right = panelRef.current.getBoundingClientRect().right;
              setWidth(clampAssistantWidth(right - (event.clientX - grab.current)));
            }}
            onLostPointerCapture={() => setResizing(false)}
            onDoubleClick={() => setWidth(defaultAssistantWidth)}
            onKeyDown={event => {
              const step = event.key === "ArrowLeft" ? 16 : event.key === "ArrowRight" ? -16 : 0;
              if (!step) return;
              event.preventDefault();
              setWidth(clampAssistantWidth(width + step));
            }}
          />
        )}
        <div className="assistant-glass-bg" aria-hidden="true" />
        <div className="assistant-inner">
          <header className="assistant-header">
            <h2><span className="assistant-icon"><Sparkles size={15} /></span>AI 助手</h2>
            <GalaxyIconButton aria-label="关闭 AI 助手" title="关闭 AI 助手" onClick={onClose}><X size={17} /></GalaxyIconButton>
          </header>
          <div className="assistant-writing">
            <GalaxySegmented<WriteMode> label="AI 写入模式" value={writeMode} descriptionId="mnotes-write-mode-description"
              options={[{ value: "manual", label: "手动插入" }, { value: "auto", label: "自动写入" }]}
              onChange={mode => {
                setWriteMode(mode);
                try { localStorage.setItem(writeModeKey, mode); } catch {}
              }} />
          </div>
          <p className="assistant-mode-description" data-mode={writeMode} id="mnotes-write-mode-description" aria-live="polite">{writeMode === "manual"
            ? "AI 先在对话中回复，你可以选择要插入笔记的内容。"
            : "本轮回复完成后，AI 会将正文追加到当前笔记末尾，你仍可编辑或撤销。"}</p>
          <div className="assistant-thread">
            <div
              className="assistant-scroll"
              ref={scroll}
              role="log"
              aria-label="对话记录"
              aria-live="off"
              onScroll={event => {
                const element = event.currentTarget;
                follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 56;
                setAtBottom(follow.current);
              }}
            >
              {!session.history.length && !pending && (
                <div className="chat-empty">
                  <span className="chat-empty-mark"><Sparkles size={22} /></span>
                  <h3>想一起研究什么？</h3>
                  <p>直接提问，或把公开网页链接放进消息中一起发送。</p>
                </div>
              )}
              {!loaded && error && <button onClick={() => setReload(value => value + 1)}>重新加载</button>}
              {before && <button onClick={async () => {
                try {
                  const response = await fetch("/api/notes/" + id + "/chat?before=" + before);
                  if (!response.ok) throw new Error();
                  const page = await response.json();
                  const current = conversation.snapshot().session;
                  const known = new Set(current.history.map(turn => turn.id));
                  update({ history: [...page.history.filter((turn: ChatTurn) => !known.has(turn.id)), ...current.history] });
                  setBefore(page.before);
                } catch { setError("历史记录读取失败，请重试。"); }
              }}>加载更早对话</button>}
              {error.includes("重试保存") && <button onClick={async () => { if (await conversation.flush()) setError(""); }}>重试保存</button>}
              {session.history.map(turn => renderTurn(turn, true))}
              {pending && renderTurn(pending, false)}
              {error && <p className="inline-error chat-error" role="alert">{error}</p>}
            </div>
            {selectionId && (
              <GalaxySurfaceButton
                glass
                className="thread-selection selection-action"
                onMouseDown={event => event.preventDefault()}
                onClick={() => {
                  const selection = selected.current;
                  if (!selection) return;
                  const sources = session.history.find(turn => turn.id + "-answer" === selection.id)?.sources ?? [];
                  insert(selection.fragment, sources);
                }}
              >
                <ArrowDownToLine size={14} />插入选中文字
              </GalaxySurfaceButton>
            )}
            {!atBottom && !selectionId && (
              <GalaxyIconButton
                glass
                className="thread-bottom"
                aria-label="回到最新消息"
                title="回到最新消息"
                onClick={() => {
                  follow.current = true;
                  scroll.current?.scrollTo({ top: scroll.current.scrollHeight, behavior: "smooth" });
                }}
              >
                <ArrowDown size={16} />
              </GalaxyIconButton>
            )}
          </div>
          <form className="assistant-form" onSubmit={send}>
            {configured === false && <p className="assistant-config" role="status">
              请在 <Link href="/settings">设置 → 模型配置</Link> 中添加模型并设为当前。
            </p>}
            {fileError && <p className="inline-error" role="alert">{fileError}</p>}
            <div className="composer">
              {quote && (
                <div className="quote-card">
                  <BookOpenText size={14} />
                  <blockquote title={quote.text.slice(0, 400)}>{quote.text}</blockquote>
                  <GalaxyIconButton type="button" aria-label="移除选区" title="移除选区" onClick={onClearQuote}>
                    <X size={14} />
                  </GalaxyIconButton>
                </div>
              )}
              {!!files.length && <ul className="chat-attachments" aria-label="待发送附件">
                {files.map(file => <li key={file.id}>
                  {file.mime.startsWith("image/") ? <img src={file.url} alt={file.name} /> : <Paperclip size={14} />}
                  <span title={file.name}>{file.name}</span>
                  <GalaxyIconButton type="button" aria-label={`移除附件 ${file.name}`} disabled={running}
                    onClick={() => { setFiles(previous => previous.filter(item => item.id !== file.id)); setFileError(""); }}>
                    <X size={13} />
                  </GalaxyIconButton>
                </li>)}
              </ul>}
              <GalaxyTextarea inline
                ref={promptInput}
                className="composer-input"
                aria-label="提示词"
                placeholder="发消息给 AI 助手，可直接粘贴网址…"
                value={session.prompt}
                onChange={event => update({ prompt: event.target.value })}
                maxLength={assistLimits.prompt}
                disabled={running}
                onPaste={event => {
                  const files = Array.from(event.clipboardData.files);
                  if (!files.length) return;
                  if (files.some(file => !file.type.startsWith("image/")) || !event.clipboardData.getData("text/plain")) event.preventDefault();
                  void addFiles(files.map(file => file.type.startsWith("image/") && !attachmentMime(file.name)
                    ? new File([file], "剪贴板图片." + (file.type.split("/")[1] || "png"), { type: file.type })
                    : file));
                }}
                rows={2}
                onKeyDown={event => {
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
              />
              <div className="composer-actions">
                <input ref={fileInput} type="file" multiple hidden accept={Object.keys(attachmentTypes).map(ext => "." + ext).join(",")}
                  onChange={event => {
                    void addFiles(Array.from(event.target.files ?? []));
                    event.target.value = "";
                  }} />
                <GalaxyIconButton
                  type="button"
                  aria-label="添加附件"
                  title="添加附件（最多 4 个，单个 5 MiB）"
                  disabled={running || readingFiles}
                  onClick={() => fileInput.current?.click()}
                >
                  <Paperclip size={17} />
                </GalaxyIconButton>
                <span className="composer-notice" role="status">{notice}</span>
                {running ? (
                  <GalaxyPrimaryButton
                    key="cancel"
                    type="button"
                    className="send-button"
                    aria-label="取消"
                    title="停止生成"
                    onClick={event => {
                      event.preventDefault();
                      cancel();
                    }}
                  >
                    <Square size={13} fill="currentColor" />
                  </GalaxyPrimaryButton>
                ) : (
                  <GalaxyPrimaryButton
                    key="send"
                    type="submit"
                    className="send-button"
                    aria-label="发送"
                    title="发送"
                    disabled={!loaded || configured === false || readingFiles || (!session.prompt.trim() && !files.length)}
                  >
                    <ArrowUp size={17} />
                  </GalaxyPrimaryButton>
                )}
              </div>
            </div>
          </form>
        </div>
      </aside>
      {open && menu && <ContextMenu point={menu} close={() => setMenu(undefined)}>
        <ClipboardItems selected={menu.selected} editable={menu.editable} close={() => setMenu(undefined)} />
        {menu.answer && !menu.selected && <button onClick={async () => {
          try { await navigator.clipboard.writeText(menu.answer!); } catch { setError("复制失败"); }
          setMenu(undefined);
        }}>复制整条回复</button>}
      </ContextMenu>}
    </>
  );
}
