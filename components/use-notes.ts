"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Note, NoteContent, NoteSummary } from "@/lib/note";
import { discardConversation, flushConversations } from "./assistant";

type SaveStatus = "saved" | "waiting" | "saving" | "error" | "conflict";
type Draft = {
  note: Note;
  status: SaveStatus;
  saveError?: string;
  dirty: boolean;
  timer?: ReturnType<typeof setTimeout>;
  saving?: Promise<void>;
};

class NoteRequestError extends Error {
  constructor(readonly status: number, detail?: string) {
    super(detail ?? String(status));
  }
}

async function json<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, options);
  if (!response.ok) {
    const body = response.status === 413 ? await response.json().catch(() => null) : null;
    throw new NoteRequestError(response.status, typeof body?.error === "string" ? body.error : undefined);
  }
  return response.json() as Promise<T>;
}

const jsonHeader = { "Content-Type": "application/json" };

export function useNotes() {
  const [notes, setNotesState] = useState<NoteSummary[]>([]);
  const notesRef = useRef<NoteSummary[]>([]);
  const [active, setActive] = useState("");
  const [requested, setRequested] = useState("");
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [, refresh] = useState(0);
  const drafts = useRef(new Map<string, Draft>());
  const activeId = useRef("");
  const requestedId = useRef("");
  const noteEpoch = useRef(0);
  const loadSequence = useRef(0);
  const removed = useRef(new Set<string>());
  const orderQueue = useRef<Promise<void>>(Promise.resolve());

  const setNotes = useCallback((updater: NoteSummary[] | ((current: NoteSummary[]) => NoteSummary[])) => {
    setNotesState(current => {
      const next = typeof updater === "function" ? updater(current) : updater;
      notesRef.current = next;
      return next;
    });
  }, []);

  const redraw = () => refresh(value => value + 1);
  const cache = (note: Note) => drafts.current.set(note.id, { note, status: "saved", dirty: false });

  // 普通编辑和自动保存保留当前客户端排好的 sortPosition，避免并发保存冲掉刚调整过的手动顺序。
  const updateList = (note: NoteSummary, preserveSort = false) =>
    setNotes(list => {
      if (removed.current.has(note.id)) return list;
      const existing = preserveSort ? list.find(item => item.id === note.id) : undefined;
      const merged = existing
        ? { ...note, folderId: existing.folderId, sortPosition: existing.sortPosition }
        : note;
      return [merged, ...list.filter(({ id }) => id !== note.id)].sort((a, b) => b.updatedAt - a.updatedAt);
    });

  function flush(draft: Draft): Promise<void> {
    clearTimeout(draft.timer);
    if (draft.saving) return draft.saving;
    if (!draft.dirty || draft.status === "conflict") return Promise.resolve();
    const saving = saveDraft(draft).finally(() => { draft.saving = undefined; });
    draft.saving = saving;
    return saving.then(() => draft.status === "waiting" ? flush(draft) : undefined);
  }

  async function saveDraft(draft: Draft) {
    draft.dirty = false;
    draft.status = "saving";
    draft.saveError = undefined;
    redraw();
    const { id, title, content, version } = draft.note;
    try {
      const saved = await json<NoteSummary>(`/api/notes/${id}`, {
        method: "PUT",
        headers: jsonHeader,
        body: JSON.stringify({ title, content, version }),
      });
      draft.note = { ...draft.note, version: saved.version, updatedAt: saved.updatedAt };
      draft.status = draft.dirty ? "waiting" : "saved";
      updateList(saved, true);
    } catch (failure) {
      draft.dirty = true;
      draft.status = failure instanceof NoteRequestError && failure.status === 409 ? "conflict" : "error";
      if (failure instanceof NoteRequestError && failure.status === 413) {
        draft.saveError = failure.message === "413" ? "笔记超过保存容量，请缩小图片或拆分笔记。" : failure.message;
      }
    }
    redraw();
  }

  function requestNote(id: string) {
    if (requestedId.current !== id) noteEpoch.current++;
    requestedId.current = id;
    setRequested(id);
  }

  function activate(id: string) {
    const previous = drafts.current.get(activeId.current);
    if (previous && previous.note.id !== id) void flush(previous);
    requestNote(id);
    activeId.current = id;
    setActive(id);
    try { sessionStorage.setItem("mnotes:active", id); } catch {}
  }

  async function select(id: string) {
    if (id === requestedId.current) return;
    const sequence = ++loadSequence.current;
    const previous = drafts.current.get(activeId.current);
    if (previous && previous.note.id !== id) void flush(previous);
    requestNote(id);
    setError("");
    setLoading(!drafts.current.has(id));
    try {
      if (!drafts.current.has(id)) {
        const note = await json<Note>(`/api/notes/${id}`);
        if (sequence !== loadSequence.current) return;
        cache(note);
      }
      activate(id);
    } catch {
      if (sequence === loadSequence.current) {
        activate(drafts.current.has(activeId.current) ? activeId.current : "");
        setError("读取笔记失败，请重新选择。");
      }
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }

  const initialize = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    setError("");
    try {
      const list = await json<NoteSummary[]>("/api/notes");
      if (sequence !== loadSequence.current) return;
      setNotes(list);
      let last = "";
      try { last = sessionStorage.getItem("mnotes:active") ?? ""; } catch {}
      const id = list.find(note => note.id === last)?.id ?? list[0]?.id;
      if (!id) return;
      const note = await json<Note>(`/api/notes/${id}`);
      if (sequence !== loadSequence.current) return;
      cache(note);
      activate(id);
    } catch {
      if (sequence === loadSequence.current) setError("读取笔记失败，请重试。");
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }, [setNotes]);

  useEffect(() => {
    void initialize();
    const warn = (event: BeforeUnloadEvent) => {
      if ([...drafts.current.values()].some(({ dirty, status }) => dirty || status === "saving")) {
        event.preventDefault();
      }
    };
    window.addEventListener("beforeunload", warn);
    // 桌面版关窗或退出前，由 Electron 等待全部草稿（包括正在进行的保存）得到结果。
    const releaseDesktop = window.mnotesDesktop?.onBeforeClose(async () => {
      const pending = [...drafts.current.values()];
      await Promise.all(pending.map(async draft => {
        do { await flush(draft); } while (draft.status === "waiting" || draft.status === "saving");
      }));
      return await flushConversations() && pending.every(draft => !draft.dirty && draft.status === "saved");
    });
    return () => {
      loadSequence.current++;
      window.removeEventListener("beforeunload", warn);
      releaseDesktop?.();
    };
  }, [initialize]);

  async function create(folderId: string | null) {
    setCreating(true);
    setError("");
    try {
      const note = await json<Note>("/api/notes", {
        method: "POST",
        headers: jsonHeader,
        body: JSON.stringify({ folderId }),
      });
      loadSequence.current++;
      cache(note);
      updateList(note, false);
      activate(note.id);
      setLoading(false);
    } catch {
      setError("新建笔记失败，请重试。");
    } finally {
      setCreating(false);
    }
  }

  function change(id: string, changes: Partial<NoteContent>) {
    const draft = drafts.current.get(id);
    if (!draft) return;
    draft.note = { ...draft.note, ...changes };
    draft.dirty = true;
    if (draft.status !== "conflict" && draft.status !== "saving") {
      draft.status = "waiting";
      clearTimeout(draft.timer);
      draft.timer = setTimeout(() => void flush(draft), 550);
    }
    redraw();
  }

  // 删除后打开 next 指定的笔记，没有可打开的笔记时回到空白页。
  async function remove(id: string, next?: string) {
    const target = drafts.current.get(id);
    clearTimeout(target?.timer);
    setError("");
    try {
      if (target) {
        do { await flush(target); } while (target.status === "waiting");
        if (target.dirty) return false;
      }
      const response = await fetch(`/api/notes/${id}`, { method: "DELETE" });
      if (!response.ok && response.status !== 404) throw new Error();
    } catch {
      if (target?.dirty) void flush(target);
      return false;
    }
    removed.current.add(id);
    drafts.current.delete(id);
    discardConversation(id);
    if (id === requestedId.current && id !== activeId.current) {
      loadSequence.current++;
      requestNote(activeId.current);
      setLoading(false);
    }
    setNotes(list => list.filter(note => note.id !== id));
    try {
      sessionStorage.removeItem("mnotes:positions:" + id);
      sessionStorage.removeItem("mnotes:ai:" + id);
    } catch {}
    if (id === activeId.current) {
      if (next) {
        void select(next);
      } else {
        loadSequence.current++;
        activate("");
        setLoading(false);
      }
    }
    return true;
  }

  function restore(note: NoteSummary) {
    removed.current.delete(note.id);
    updateList(note);
  }

  async function move(id: string, folderId: string | null) {
    setError("");
    try {
      const moved = await json<NoteSummary>(`/api/notes/${id}`, {
        method: "PATCH",
        headers: jsonHeader,
        body: JSON.stringify({ folderId }),
      });
      const target = drafts.current.get(id);
      if (target) target.note = { ...target.note, folderId: moved.folderId, sortPosition: moved.sortPosition };
      setNotes(list =>
        list.map(note => (note.id === id ? { ...note, folderId: moved.folderId, sortPosition: moved.sortPosition } : note)),
      );
    } catch {
      setError("移动笔记失败，请重试。");
    }
  }

  // 文件夹被删除后，原先归在里面的笔记按既有顺序追加到未分类末尾。
  function unfile(folderId: string) {
    setNotes(list => {
      const moved = list
        .filter(note => note.folderId === folderId)
        .sort((a, b) => a.sortPosition - b.sortPosition || a.id.localeCompare(b.id));
      if (!moved.length) return list;
      const maxUnfiled = list
        .filter(note => note.folderId === null)
        .reduce((max, note) => Math.max(max, note.sortPosition), -1);
      const nextPositions = new Map(moved.map((note, idx) => [note.id, maxUnfiled + 1 + idx]));
      for (const item of drafts.current.values()) {
        const nextPos = nextPositions.get(item.note.id);
        if (nextPos !== undefined) item.note = { ...item.note, folderId: null, sortPosition: nextPos };
      }
      return list.map(note => {
        const nextPos = nextPositions.get(note.id);
        return nextPos !== undefined ? { ...note, folderId: null, sortPosition: nextPos } : note;
      });
    });
  }

  function ingest(imported: Note[]) {
    if (!imported.length) return;
    loadSequence.current++;
    for (const note of imported) cache(note);
    const importedIds = new Set(imported.map(note => note.id));
    setNotes(list =>
      [...imported, ...list.filter(({ id }) => !importedIds.has(id))].sort((a, b) => b.updatedAt - a.updatedAt),
    );
    activate(imported[0].id);
    setLoading(false);
  }

  async function flushActive(): Promise<boolean> {
    const current = drafts.current.get(activeId.current);
    if (!current) return true;
    if (current.dirty) await flush(current);
    return current.status !== "error" && current.status !== "conflict";
  }

  async function reorder(folderId: string | null, id: string, target: string, after: boolean) {
    const currentList = notesRef.current;
    const members = currentList.filter(note => (note.folderId ?? null) === folderId);
    const prevOrder = members
      .slice()
      .sort((a, b) => a.sortPosition - b.sortPosition || a.id.localeCompare(b.id))
      .map(note => note.id);
    if (id === target || !prevOrder.includes(id) || !prevOrder.includes(target)) return;
    const nextOrder = prevOrder.slice();
    nextOrder.splice(nextOrder.indexOf(id), 1);
    nextOrder.splice(nextOrder.indexOf(target) + Number(after), 0, id);
    if (nextOrder.every((key, index) => key === prevOrder[index])) return;

    const applyPositions = (positions: Map<string, number>) => {
      for (const [noteId, pos] of positions) {
        const item = drafts.current.get(noteId);
        if (item) item.note = { ...item.note, sortPosition: pos };
      }
      setNotes(current =>
        current.map(note =>
          (note.folderId ?? null) === folderId && positions.has(note.id)
            ? { ...note, sortPosition: positions.get(note.id)! }
            : note,
        ),
      );
    };

    setError("");
    applyPositions(new Map(nextOrder.map((key, index) => [key, index])));

    orderQueue.current = orderQueue.current.then(async () => {
      try {
        const stored = await json<string[]>("/api/notes/order", {
          method: "PUT",
          headers: jsonHeader,
          body: JSON.stringify({ folderId, id, target, after }),
        });
        applyPositions(new Map(stored.map((key, index) => [key, index])));
      } catch {
        try {
          const fresh = await json<NoteSummary[]>("/api/notes");
          setNotes(fresh);
        } catch {
          applyPositions(new Map(members.map(note => [note.id, note.sortPosition])));
        }
        setError("排序保存失败，请刷新后重试。");
      }
    });
    await orderQueue.current;
  }

  const draft = drafts.current.get(active);
  return {
    notes,
    active,
    requested,
    draft,
    loading,
    creating,
    error,
    create,
    select,
    change,
    remove,
    restore,
    move,
    reorder,
    unfile,
    ingest,
    flushActive,
    isCurrent: (id: string, since?: number) =>
      activeId.current === id && requestedId.current === id && (since === undefined || noteEpoch.current === since)
        ? noteEpoch.current
        : (false as const),
    retry: () => (draft ? void flush(draft) : void initialize()),
  };
}
