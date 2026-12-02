"use client";

import {
  BookOpen,
  FileText,
  FileUp,
  Folder as FolderIcon,
  FolderPlus,
  Inbox,
  LayoutDashboard,
  Library,
  NotebookText,
  PanelLeft,
  Pencil,
  Plus,
  Settings as SettingsIcon,
  Trash2,
} from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  type CSSProperties,
  type DragEvent,
  type FormEvent,
  type ReactNode,
  ViewTransition,
  createContext,
  useContext,
  useDeferredValue,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { folderNameLimit, untitled, type Folder, type Note, type NoteSummary, type TrashedNote } from "@/lib/note";
import { emptyProfile, type Profile } from "@/lib/profile";
import { useContentTransition } from "./use-content-transition";
import { Dashboard } from "./dashboard";
import {
  GalaxyAvatar,
  GalaxyBrandMark,
  GalaxyGlassModal,
  GalaxyIconButton,
  GalaxyInput,
  GalaxyPrimaryButton,
  GalaxySearchInput,
  GalaxySurfaceButton,
} from "./galaxy-ui";
import { ImportModal } from "./import-modal";
import { NoteEditor, type OutgoingPaper, type PaperSnapshot } from "./note-editor";
import { ThemeToggle } from "./theme-toggle";
import { Settings, type SettingsTab } from "./settings";
import { useNotes } from "./use-notes";

type Dialog =
  | { kind: "delete-note"; note: NoteSummary }
  | { kind: "purge-note"; note: TrashedNote }
  | { kind: "folder"; folder?: Folder; name: string }
  | { kind: "delete-folder"; folder: Folder };

type WorkspaceContextValue = {
  notes: ReturnType<typeof useNotes>;
  folders: Folder[];
  assistant: boolean;
  setAssistant: (open: boolean) => void;
  tocOpen: boolean;
  setTocOpen: (open: boolean) => void;
  newNote: () => void;
  openImport: () => void;
  requestDeleteCurrentNote: () => void;
  openNoteFromDashboard: (id: string) => void;
  setProfile: (profile: Profile) => void;
};

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

function useWorkspace() {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error("Missing WorkspaceShell");
  return ctx;
}

const date = new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const jsonHeader = { "Content-Type": "application/json" };
const widthKey = "mnotes:sidebar-width";
const tocOpenKey = "mnotes:toc-open";
const libraryOverlayQuery = "(max-width: 780px)";
const tocOverlayQuery = "(max-width: 1439px)";
const assistantOverlayQuery = "(max-width: 959px)";
const compactLibraryQuery = "(min-width: 960px) and (max-width: 1279px)";
const defaultWidth = 264;
const clampWidth = (value: number) => Math.round(Math.min(Math.max(value, 208), 480));
const allNotes = "all";
const unfiled = "none";

function FolderRow({
  icon,
  name,
  count,
  active,
  dropOver,
  onSelect,
  onDragOver,
  onDragLeave,
  onDrop,
  children,
}: {
  icon: ReactNode;
  name: string;
  count: number;
  active: boolean;
  dropOver?: boolean;
  onSelect: () => void;
  onDragOver?: (event: DragEvent<HTMLDivElement>) => void;
  onDragLeave?: (event: DragEvent<HTMLDivElement>) => void;
  onDrop?: (event: DragEvent<HTMLDivElement>) => void;
  children?: ReactNode;
}) {
  return (
    <div
      className="folder-row"
      data-active={active || undefined}
      data-drop-over={dropOver || undefined}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <button type="button" className="folder-main" aria-current={active ? "true" : undefined} onClick={onSelect}>
        {icon}
        <span className="folder-name">{name}</span>
        <span className="folder-count">{count}</span>
      </button>
      {children && <div className="row-actions">{children}</div>}
    </div>
  );
}

type ReorderTarget = {
  id: string;
  after: boolean;
};

function computeReorderTarget(
  listEl: HTMLElement,
  clientY: number,
  shown: NoteSummary[],
  draggedId: string,
): ReorderTarget | undefined {
  const draggedIndex = shown.findIndex(item => item.id === draggedId);
  if (draggedIndex === -1 || shown.length < 2) return undefined;
  const rows = Array.from(listEl.querySelectorAll<HTMLElement>(".note-row[data-note-id]"));
  if (rows.length !== shown.length) return undefined;

  let slot: number | undefined;
  const firstRect = rows[0].getBoundingClientRect();
  const lastRect = rows[rows.length - 1].getBoundingClientRect();

  if (clientY <= firstRect.top) {
    slot = 0;
  } else if (clientY >= lastRect.bottom) {
    slot = shown.length;
  } else {
    for (let i = 0; i < rows.length; i++) {
      const rect = rows[i].getBoundingClientRect();
      if (clientY >= rect.top && clientY <= rect.bottom) {
        if (i === draggedIndex) return undefined;
        const splitY = i > draggedIndex ? rect.top + rect.height * 0.35 : rect.top + rect.height * 0.65;
        slot = clientY >= splitY ? i + 1 : i;
        break;
      }
      if (i + 1 < rows.length) {
        const nextRect = rows[i + 1].getBoundingClientRect();
        if (clientY > rect.bottom && clientY < nextRect.top) {
          slot = i + 1;
          break;
        }
      }
    }
  }

  if (slot === undefined || slot === draggedIndex || slot === draggedIndex + 1) {
    return undefined;
  }
  if (slot < shown.length) {
    return { id: shown[slot].id, after: false };
  }
  return { id: shown[shown.length - 1].id, after: true };
}

export function WorkspaceShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const notes = useNotes();
  const [desktopSidebar, setDesktopSidebar] = useState(true);
  const [mobileLibrary, setMobileLibrary] = useState(false);
  const [compactLibraryViewport, setCompactLibraryViewport] = useState(false);
  const [expandedWithAssistant, setExpandedWithAssistant] = useState(false);
  const [assistant, setAssistant] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<{ query: string; notes: NoteSummary[]; error?: boolean }>();
  const [folders, setFolders] = useState<Folder[]>([]);
  const [filter, setFilter] = useState(allNotes);
  const [profile, setProfile] = useState<Profile>(emptyProfile);
  const [dialog, setDialog] = useState<Dialog>();
  const [trashOpen, setTrashOpen] = useState(false);
  const [trash, setTrash] = useState<TrashedNote[]>();
  const [trashError, setTrashError] = useState("");
  const [trashRefresh, setTrashRefresh] = useState(0);
  const [dialogError, setDialogError] = useState("");
  const [busy, setBusy] = useState(false);
  const [optimisticPath, setOptimisticPath] = useState<string | null>(null);
  const [draggingNoteId, setDraggingNoteId] = useState<string>();
  const [insertion, setInsertion] = useState<ReorderTarget>();
  const [dropTarget, setDropTarget] = useState<string>();
  const [width, setWidth] = useState(defaultWidth);
  const [resizing, setResizing] = useState(false);
  const [ready, setReady] = useState(false);
  const draggingIdRef = useRef<string | undefined>(undefined);
  const grab = useRef(0);
  const mobileLibraryTrigger = useRef<HTMLButtonElement>(null);
  const libraryRef = useRef<HTMLElement>(null);
  const query = search.trim();

  useEffect(() => {
    const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
    function acknowledgeClick(event: MouseEvent) {
      if (reducedMotion.matches || !(event.target instanceof Element)) return;
      const control = event.target.closest<HTMLElement>('button, a[href], summary, input:is([type="checkbox"], [type="radio"]), [role="button"], [role="combobox"], [role="option"], [role="tab"], [role="menuitem"]');
      if (!control || control.matches(':disabled, [aria-disabled="true"]')) return;
      control.animate([{ scale: "0.975" }, { scale: "1" }], { duration: 150, easing: "ease-out" });
    }
    document.addEventListener("click", acknowledgeClick, true);
    return () => document.removeEventListener("click", acknowledgeClick, true);
  }, []);

  useEffect(() => {
    setOptimisticPath(null);
  }, [pathname]);

  const effectivePath = optimisticPath ?? pathname;
  const showTrash = useDeferredValue(trashOpen) && pathname === "/";
  const activeRoute = effectivePath.startsWith("/dashboard")
    ? "dashboard"
    : effectivePath.startsWith("/settings")
      ? "settings"
      : "notes";
  const compactLibrary = activeRoute === "notes" && compactLibraryViewport && assistant;
  const sidebar = mobileLibrary || (compactLibrary ? expandedWithAssistant : desktopSidebar);

  useEffect(() => {
    if (!trashOpen || activeRoute !== "notes") return;
    const controller = new AbortController();
    async function loadTrash() {
      try {
        const response = await fetch("/api/notes/trash", { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error();
        const list = await response.json() as TrashedNote[];
        if (!controller.signal.aborted) setTrash(list);
      } catch {
        if (!controller.signal.aborted) setTrashError("无法加载回收站，请重新打开。");
      }
    }
    void loadTrash();
    return () => controller.abort();
  }, [trashOpen, activeRoute, trashRefresh]);

  useEffect(() => {
    const medium = matchMedia(compactLibraryQuery);
    const syncViewport = () => setCompactLibraryViewport(medium.matches);
    syncViewport();
    medium.addEventListener("change", syncViewport);
    return () => medium.removeEventListener("change", syncViewport);
  }, []);

  useEffect(() => {
    router.prefetch("/");
    router.prefetch("/dashboard");
    router.prefetch("/settings");
  }, [router]);

  useEffect(() => {
    if (!query) return;
    const abort = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/notes?q=${encodeURIComponent(query)}`, { signal: abort.signal });
        if (!response.ok) throw new Error();
        const found: NoteSummary[] = await response.json();
        if (!abort.signal.aborted) setResults({ query, notes: found });
      } catch {
        if (!abort.signal.aborted) setResults({ query, notes: [], error: true });
      }
    }, 160);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [query, notes.notes]);

  useEffect(() => {
    const abort = new AbortController();
    async function load<T>(url: string, apply: (value: T) => void) {
      try {
        const response = await fetch(url, { signal: abort.signal });
        if (response.ok) apply(await response.json());
      } catch {}
    }
    void load<Folder[]>("/api/folders", setFolders);
    void load<Profile>("/api/settings/profile", setProfile);
    try {
      const stored = Number(localStorage.getItem(widthKey));
      if (stored) setWidth(clampWidth(stored));
      const storedToc = localStorage.getItem(tocOpenKey);
      if (!matchMedia(tocOverlayQuery).matches && storedToc === "true") setTocOpen(true);
    } catch {}
    const frame = requestAnimationFrame(() => setReady(true));
    return () => {
      abort.abort();
      cancelAnimationFrame(frame);
    };
  }, []);

  useEffect(() => {
    if (!ready || resizing) return;
    try { localStorage.setItem(widthKey, String(width)); } catch {}
  }, [ready, resizing, width]);

  useEffect(() => {
    if (!ready || matchMedia(tocOverlayQuery).matches) return;
    try { localStorage.setItem(tocOpenKey, String(tocOpen)); } catch {}
  }, [ready, tocOpen]);

  useEffect(() => {
    if (mobileLibrary) libraryRef.current?.querySelector("button")?.focus();
    const mobile = matchMedia(libraryOverlayQuery);
    const floatingToc = matchMedia(tocOverlayQuery);
    const floatingAssistant = matchMedia(assistantOverlayQuery);
    function onResize() {
      if (!mobile.matches) setMobileLibrary(false);
    }
    function onTocResize() {
      if (floatingToc.matches) setTocOpen(false);
    }
    function focusFloatingAssistant() {
      if (!assistant || !floatingAssistant.matches || document.querySelector(".gx-modal-backdrop")) return;
      const panel = document.querySelector(".assistant[data-open='true']");
      if (!panel?.contains(document.activeElement)) {
        panel?.querySelector<HTMLButtonElement>(".assistant-header .gx-icon-btn")?.focus({ preventScroll: true });
      }
    }
    function onEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector(".gx-modal-backdrop")) return;
      if (mobileLibrary) {
        setMobileLibrary(false);
        mobileLibraryTrigger.current?.focus();
      } else if (assistant && floatingAssistant.matches) {
        setAssistant(false);
        document.querySelector<HTMLButtonElement>(".assistant-toggle")?.focus();
      } else if (tocOpen && matchMedia(tocOverlayQuery).matches) {
        setTocOpen(false);
        document.querySelector<HTMLButtonElement>(".toc-toggle")?.focus();
      }
    }
    mobile.addEventListener("change", onResize);
    floatingToc.addEventListener("change", onTocResize);
    floatingAssistant.addEventListener("change", focusFloatingAssistant);
    window.addEventListener("keydown", onEscape);
    const focusFrame = requestAnimationFrame(focusFloatingAssistant);
    return () => {
      cancelAnimationFrame(focusFrame);
      mobile.removeEventListener("change", onResize);
      floatingToc.removeEventListener("change", onTocResize);
      floatingAssistant.removeEventListener("change", focusFloatingAssistant);
      window.removeEventListener("keydown", onEscape);
    };
  }, [assistant, mobileLibrary, tocOpen]);

  const folderNames = new Map(folders.map(folder => [folder.id, folder.name]));
  const folderOf = (note: NoteSummary) => (note.folderId && folderNames.has(note.folderId) ? note.folderId : unfiled);
  const counts = new Map<string, number>();
  for (const note of notes.notes) counts.set(folderOf(note), (counts.get(folderOf(note)) ?? 0) + 1);
  const shown = query
    ? results?.query === query
      ? results.notes.filter(result => notes.notes.some(note => note.id === result.id))
      : []
    : filter === allNotes
      ? notes.notes
      : notes.notes.filter(note => folderOf(note) === filter).sort((a, b) => a.sortPosition - b.sortPosition || a.id.localeCompare(b.id));
  const noteListRef = useContentTransition<HTMLElement>(filter, true);
  const heading = query ? "搜索结果" : filter === allNotes ? "最近编辑" : filter === unfiled ? "未分类" : folderNames.get(filter) ?? "";
  const titleOf = (note: NoteSummary) =>
    (note.id === notes.draft?.note.id ? notes.draft.note.title : note.title).trim() || untitled;

  function closeMobileLibrary() {
    if (!mobileLibrary) return;
    setMobileLibrary(false);
    mobileLibraryTrigger.current?.focus();
  }

  function clearDragState() {
    draggingIdRef.current = undefined;
    setDraggingNoteId(undefined);
    setInsertion(undefined);
    setDropTarget(undefined);
  }

  function navigateTo(href: string) {
    const basePath = href.split("?")[0] || "/";
    setOptimisticPath(basePath);
    router.push(href);
  }

  function go(href: string) {
    closeMobileLibrary();
    const basePath = href.split("?")[0] || "/";
    if (href === effectivePath || (basePath === effectivePath && !href.includes("?"))) return;
    navigateTo(href);
  }

  function openNote(id: string) {
    setTrashOpen(false);
    closeMobileLibrary();
    if (!matchMedia(tocOverlayQuery).matches) setTocOpen(true);
    void notes.select(id);
    if (activeRoute !== "notes") navigateTo("/");
  }

  function openNoteFromDashboard(id: string) {
    setTrashOpen(false);
    setFilter(allNotes);
    setSearch("");
    if (!matchMedia(tocOverlayQuery).matches) setTocOpen(true);
    void notes.select(id);
    navigateTo("/");
  }

  const pickFolder = (id: string) => {
    setTrashOpen(false);
    setFilter(id);
    setSearch("");
    if (activeRoute !== "notes") navigateTo("/");
  };
  const closeDialog = () => {
    setDialog(undefined);
    setDialogError("");
  };
  const newNote = () => {
    setTrashOpen(false);
    closeMobileLibrary();
    setSearch("");
    if (activeRoute !== "notes") navigateTo("/");
    void notes.create(folderNames.has(filter) ? filter : null);
  };

  function bindFolderDrop(targetKey: string) {
    return {
      dropOver: dropTarget === targetKey,
      onDragOver: (event: DragEvent<HTMLDivElement>) => {
        if (!draggingIdRef.current && !draggingNoteId && !Array.from(event.dataTransfer.types).includes("application/x-mnotes-note")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        if (insertion) setInsertion(undefined);
        if (dropTarget !== targetKey) setDropTarget(targetKey);
      },
      onDragLeave: (event: DragEvent<HTMLDivElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null) && dropTarget === targetKey) {
          setDropTarget(undefined);
        }
      },
      onDrop: (event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        const noteId = event.dataTransfer.getData("application/x-mnotes-note") || draggingIdRef.current || draggingNoteId;
        clearDragState();
        if (!noteId) return;
        const targetFolderId = targetKey === unfiled ? null : targetKey;
        const targetNote = notes.notes.find(item => item.id === noteId);
        if (targetNote && (targetNote.folderId ?? null) !== targetFolderId) {
          void notes.move(noteId, targetFolderId);
        }
      },
    };
  }

  async function confirmDeleteNote(note: NoteSummary) {
    setBusy(true);
    const index = shown.findIndex(item => item.id === note.id);
    const next = shown[index + 1] ?? shown[index - 1] ?? notes.notes.find(item => item.id !== note.id);
    const done = await notes.remove(note.id, next?.id);
    setBusy(false);
    if (done) closeDialog();
    else setDialogError("删除笔记失败，请重试。");
  }

  function openTrash() {
    setTrash(undefined);
    setTrashError("");
    setTrashOpen(true);
    setTrashRefresh(value => value + 1);
    go("/");
  }

  async function changeTrash(note: TrashedNote, action: "restore" | "delete") {
    setBusy(true);
    setTrashError("");
    setDialogError("");
    try {
      const response = await fetch("/api/notes/trash", {
        method: "POST", headers: jsonHeader, body: JSON.stringify({ ...note, action }),
      });
      if (response.status === 409) {
        setTrash(items => items?.filter(item => item.id !== note.id));
        closeDialog();
        setTrashError("笔记已恢复、删除或超过保留期限。");
        return;
      }
      if (!response.ok) throw new Error();
      if (action === "restore") notes.restore(await response.json() as NoteSummary);
      setTrash(items => items?.filter(item => item.id !== note.id));
      closeDialog();
    } catch {
      (action === "delete" ? setDialogError : setTrashError)("操作失败，请重试。");
    } finally {
      setBusy(false);
    }
  }

  async function saveFolder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (dialog?.kind !== "folder") return;
    const editing = dialog.folder;
    const name = dialog.name.trim();
    if (!name) {
      setDialogError("请输入文件夹名称。");
      return;
    }
    setBusy(true);
    let message = "保存文件夹失败，请重试。";
    try {
      const response = await fetch(editing ? `/api/folders/${editing.id}` : "/api/folders", {
        method: editing ? "PATCH" : "POST",
        headers: jsonHeader,
        body: JSON.stringify({ name }),
      });
      const data = await response.json();
      if (response.ok) {
        setFolders(list => (editing ? list.map(item => (item.id === editing.id ? data : item)) : [...list, data]));
        if (!editing) pickFolder(data.id);
        message = "";
      } else if (typeof data.error === "string") {
        message = data.error;
      }
    } catch {}
    setBusy(false);
    if (message) setDialogError(message);
    else closeDialog();
  }

  async function confirmDeleteFolder(folder: Folder) {
    setBusy(true);
    let done = false;
    try {
      const response = await fetch(`/api/folders/${folder.id}`, { method: "DELETE" });
      done = response.ok || response.status === 404;
    } catch {}
    setBusy(false);
    if (!done) {
      setDialogError("删除文件夹失败，请重试。");
      return;
    }
    setFolders(list => list.filter(item => item.id !== folder.id));
    notes.unfile(folder.id);
    if (filter === folder.id) setFilter(allNotes);
    closeDialog();
  }

  function handleImported(created: Note[], targetFolderId: string | null) {
    setTrashOpen(false);
    setSearch("");
    if (targetFolderId && filter !== allNotes && filter !== targetFolderId) {
      setFilter(targetFolderId);
    } else if (!targetFolderId && filter !== allNotes && filter !== unfiled) {
      setFilter(allNotes);
    }
    notes.ingest(created);
    if (!matchMedia(tocOverlayQuery).matches) setTocOpen(true);
    if (activeRoute !== "notes") navigateTo("/");
  }

  const ctxValue: WorkspaceContextValue = {
    notes,
    folders,
    assistant,
    setAssistant: open => {
      if (open && matchMedia(assistantOverlayQuery).matches) setTocOpen(false);
      if (open) setExpandedWithAssistant(false);
      setAssistant(open);
    },
    tocOpen,
    setTocOpen: open => {
      if (open && matchMedia(assistantOverlayQuery).matches) setAssistant(false);
      setTocOpen(open);
    },
    newNote,
    openImport: () => setImportOpen(true),
    requestDeleteCurrentNote: () => notes.draft && setDialog({ kind: "delete-note", note: notes.draft.note }),
    openNoteFromDashboard,
    setProfile,
  };

  return (
    <WorkspaceContext.Provider value={ctxValue}>
      <div className="workspace" data-resizing={resizing || undefined} data-library-open={mobileLibrary || undefined}>
        <div className="window-drag" aria-hidden="true"><WindowTitle /></div>
        <header className="workspace-mobile-header">
          <div className="brand"><GalaxyBrandMark /><span className="brand-name">MNotes</span></div>
          <button
            ref={mobileLibraryTrigger}
            type="button"
            className="gx-btn gx-btn-surface"
            aria-controls="mnotes-library"
            aria-expanded={mobileLibrary}
            onClick={() => {
              setTocOpen(false);
              setAssistant(false);
              setMobileLibrary(true);
            }}
          ><PanelLeft size={17} />笔记列表</button>
        </header>
        {mobileLibrary && <div className="library-backdrop" aria-hidden="true" onClick={closeMobileLibrary} />}
        <aside
          ref={libraryRef}
          id="mnotes-library"
          className={`library ${sidebar ? "" : "library-collapsed"}`}
          aria-label="笔记列表"
          data-ready={ready || undefined}
          style={{ "--library-width": width + "px" } as CSSProperties}
        >
          <div className="library-brand">
            <div className="brand">
              <GalaxyBrandMark />
              <span className="brand-name">MNotes</span>
            </div>
            <GalaxyIconButton
              onClick={() => {
                if (mobileLibrary) closeMobileLibrary();
                else if (compactLibrary) setExpandedWithAssistant(!expandedWithAssistant);
                else setDesktopSidebar(!desktopSidebar);
              }}
              aria-expanded={sidebar}
              aria-label={sidebar ? "收起笔记列表" : "展开笔记列表"}
              title={sidebar ? "收起笔记列表" : "展开笔记列表"}
            >
              <PanelLeft size={17} />
            </GalaxyIconButton>
          </div>

          <div className="library-top-actions">
            <GalaxyPrimaryButton
              className={sidebar ? "new-note" : "rail-new"}
              onClick={newNote}
              disabled={notes.creating || (notes.loading && !notes.active)}
              aria-label="新建笔记"
              title="新建笔记"
            >
              <Plus size={16} />
              <span className="new-note-label">新建笔记</span>
            </GalaxyPrimaryButton>
            <GalaxySurfaceButton
              className={sidebar ? "import-note-btn" : "rail-new"}
              onClick={() => {
                closeMobileLibrary();
                setImportOpen(true);
              }}
              aria-label="导入笔记"
              title="导入笔记（支持批量导入 MD / PDF / Word / Excel）"
            >
              <FileUp size={16} />
              <span className="new-note-label">导入</span>
            </GalaxySurfaceButton>
          </div>

          {sidebar && (
            <GalaxySearchInput
              aria-label="搜索笔记"
              placeholder="搜索标题或正文"
              maxLength={200}
              value={search}
              onChange={event => setSearch(event.target.value)}
              onClear={() => setSearch("")}
            />
          )}

          <nav className="library-nav" aria-label="页面">
            <button
              type="button"
              className="nav-row"
              data-active={activeRoute === "notes" && !trashOpen || undefined}
              aria-current={activeRoute === "notes" && !trashOpen ? "page" : undefined}
              title="笔记"
              onClick={() => { setTrashOpen(false); go("/"); }}
            >
              <NotebookText size={16} />
              <span className="nav-label">笔记</span>
            </button>
            <button
              type="button"
              className="nav-row"
              data-active={activeRoute === "dashboard" || undefined}
              aria-current={activeRoute === "dashboard" ? "page" : undefined}
              title="看板"
              onClick={() => go("/dashboard")}
            >
              <LayoutDashboard size={16} />
              <span className="nav-label">看板</span>
            </button>
            <button type="button" className="nav-row"
              data-active={activeRoute === "notes" && trashOpen || undefined}
              aria-current={activeRoute === "notes" && trashOpen ? "page" : undefined}
              title="回收站" onClick={openTrash}>
              <Trash2 size={16} /><span className="nav-label">回收站</span>
            </button>
          </nav>

          {sidebar && (
            <>
              <div className="library-heading">
                <span>文件夹</span>
                <GalaxyIconButton
                  className="heading-action"
                  aria-label="新建文件夹"
                  title="新建文件夹"
                  onClick={() => setDialog({ kind: "folder", name: "" })}
                >
                  <FolderPlus size={15} />
                </GalaxyIconButton>
              </div>
              <div className="folder-list" aria-label="文件夹列表">
                <FolderRow
                  icon={<Library size={16} />}
                  name="全部笔记"
                  count={notes.notes.length}
                  active={filter === allNotes}
                  onSelect={() => pickFolder(allNotes)}
                />
                {folders.map(folder => (
                  <FolderRow
                    key={folder.id}
                    icon={<FolderIcon size={16} />}
                    name={folder.name}
                    count={counts.get(folder.id) ?? 0}
                    active={filter === folder.id}
                    onSelect={() => pickFolder(folder.id)}
                    {...bindFolderDrop(folder.id)}
                  >
                    <GalaxyIconButton
                      className="row-action"
                      aria-label="重命名文件夹"
                      title="重命名文件夹"
                      onClick={() => setDialog({ kind: "folder", folder, name: folder.name })}
                    >
                      <Pencil size={13} />
                    </GalaxyIconButton>
                    <GalaxyIconButton
                      className="row-action"
                      aria-label="删除文件夹"
                      title="删除文件夹"
                      onClick={() => setDialog({ kind: "delete-folder", folder })}
                    >
                      <Trash2 size={13} />
                    </GalaxyIconButton>
                  </FolderRow>
                ))}
                <FolderRow
                  icon={<Inbox size={16} />}
                  name="未分类"
                  count={counts.get(unfiled) ?? 0}
                  active={filter === unfiled}
                  onSelect={() => pickFolder(unfiled)}
                  {...bindFolderDrop(unfiled)}
                />
              </div>

              <div className="library-heading">
                <span className="library-heading-text">{query ? "搜索结果" : filter === allNotes ? "最近编辑" : "笔记"}</span>
                {query && <span className="library-count">{shown.length}</span>}
              </div>
              <nav
                ref={noteListRef}
                className="note-list"
                aria-label={heading}
                onDragOver={event => {
                  const activeDragId = draggingIdRef.current || draggingNoteId;
                  if (query || filter === allNotes || !activeDragId || !noteListRef.current) return;
                  if (!shown.some(item => item.id === activeDragId)) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  if (dropTarget) setDropTarget(undefined);
                  const next = computeReorderTarget(noteListRef.current, event.clientY, shown, activeDragId);
                  if (next?.id !== insertion?.id || next?.after !== insertion?.after) {
                    setInsertion(next);
                  }
                }}
                onDragLeave={event => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                    setInsertion(undefined);
                  }
                }}
                onDrop={event => {
                  const activeDragId = event.dataTransfer.getData("application/x-mnotes-note") || draggingIdRef.current || draggingNoteId;
                  if (query || filter === allNotes || !activeDragId || !noteListRef.current) return;
                  if (!shown.some(item => item.id === activeDragId)) return;
                  event.preventDefault();
                  const target = computeReorderTarget(noteListRef.current, event.clientY, shown, activeDragId) ?? insertion;
                  const targetFolderId = filter === unfiled ? null : filter;
                  clearDragState();
                  if (target && target.id !== activeDragId) {
                    void notes.reorder(targetFolderId, activeDragId, target.id, target.after);
                  }
                }}
              >
                {shown.map(note => {
                  const selected = note.id === notes.requested;
                  const pending = selected && notes.requested !== notes.active;
                  const folderName = (query || filter === allNotes) && note.folderId ? folderNames.get(note.folderId) : undefined;
                  return (
                    <div
                      key={note.id}
                      className={`note-row ${selected && activeRoute === "notes" && !trashOpen ? "selected" : ""}`}
                      data-note-id={note.id}
                      data-dragging={draggingNoteId === note.id || undefined}
                      data-insertion={
                        draggingNoteId && insertion?.id === note.id
                          ? insertion.after
                            ? "after"
                            : "before"
                          : undefined
                      }
                    >
                      <button
                        type="button"
                        draggable
                        className="note-row-main"
                        aria-current={selected ? "true" : undefined}
                        aria-busy={pending || undefined}
                        onDragStart={event => {
                          event.dataTransfer.effectAllowed = "move";
                          event.dataTransfer.setData("application/x-mnotes-note", note.id);
                          event.dataTransfer.setData("text/plain", titleOf(note));
                          draggingIdRef.current = note.id;
                          setInsertion(undefined);
                          setDropTarget(undefined);
                          setDraggingNoteId(note.id);
                        }}
                        onDragEnd={clearDragState}
                        onClick={() => openNote(note.id)}
                      >
                        <FileText size={16} />
                        <span>
                          <strong>{titleOf(note)}</strong>
                          <small>
                            {date.format(note.updatedAt)}
                            {folderName ? ` · ${folderName}` : ""}
                          </small>
                        </span>
                      </button>
                      <div className="row-actions">
                        <GalaxyIconButton
                          className="row-action"
                          aria-label="删除笔记"
                          title="删除笔记"
                          onClick={() => setDialog({ kind: "delete-note", note })}
                        >
                          <Trash2 size={13} />
                        </GalaxyIconButton>
                      </div>
                    </div>
                  );
                })}
                {!shown.length && (query || !notes.loading) && (
                  <p className="list-empty">
                    {!query
                      ? filter === allNotes
                        ? "还没有笔记"
                        : "这里还没有笔记"
                      : results?.query !== query
                        ? "正在搜索…"
                        : results.error
                          ? "搜索失败"
                          : "没有找到笔记"}
                  </p>
                )}
              </nav>
            </>
          )}

          <div className="library-footer">
            <button
              type="button"
              className="profile-chip"
              aria-label="个人资料"
              title="个人资料"
              onClick={() => go("/settings?tab=profile")}
            >
              <GalaxyAvatar name={profile.name} src={profile.avatar} size={30} />
              <span className="profile-chip-text">
                <strong>{profile.name || "未设置昵称"}</strong>
                {profile.headline && <small>{profile.headline}</small>}
              </span>
            </button>
            <div className="library-footer-controls">
              <ThemeToggle />
              <GalaxyIconButton
                aria-label="设置"
                title="设置"
                active={activeRoute === "settings"}
                onClick={() => go("/settings")}
              >
                <SettingsIcon size={17} />
              </GalaxyIconButton>
            </div>
          </div>

          {sidebar && (
            <div
              className="library-resizer"
              role="separator"
              aria-orientation="vertical"
              aria-label="调整侧边栏宽度"
              aria-valuemin={clampWidth(0)}
              aria-valuemax={clampWidth(Infinity)}
              aria-valuenow={width}
              tabIndex={0}
              title="拖动调整宽度，双击恢复默认"
              data-active={resizing || undefined}
              onPointerDown={event => {
                event.preventDefault();
                event.currentTarget.setPointerCapture(event.pointerId);
                grab.current = event.currentTarget.parentElement!.getBoundingClientRect().right - event.clientX;
                setResizing(true);
              }}
              onPointerMove={event => {
                if (!resizing) return;
                const left = event.currentTarget.parentElement!.getBoundingClientRect().left;
                setWidth(clampWidth(event.clientX + grab.current - left));
              }}
              onLostPointerCapture={() => setResizing(false)}
              onDoubleClick={() => setWidth(defaultWidth)}
              onKeyDown={event => {
                const step = event.key === "ArrowLeft" ? -16 : event.key === "ArrowRight" ? 16 : 0;
                if (!step) return;
                event.preventDefault();
                setWidth(clampWidth(width + step));
              }}
            />
          )}
        </aside>

        <div className="workspace-content" inert={mobileLibrary}>
          <ViewTransition key={showTrash ? "trash" : pathname} enter="page-enter" exit="page-exit" default="none">
          {showTrash ? (
            <main className="page trash-page" aria-labelledby="trash-title">
              <div className="page-inner">
              <header className="page-header">
                <h1 id="trash-title">回收站</h1>
                <p>笔记自删除起保留 7 天。</p>
              </header>
              {trashError && <div className="trash-error" role="alert">
                <span className="inline-error">{trashError}</span>
                {!trash && <GalaxySurfaceButton type="button" onClick={openTrash}>重试</GalaxySurfaceButton>}
              </div>}
              {!trash && !trashError && <p className="gx-card card-empty" role="status">正在加载回收站…</p>}
              {trash?.length === 0 && <p className="gx-card card-empty">回收站为空。</p>}
              {!!trash?.length && <ul className="gx-card trash-list">
                {trash?.map(note => (
                  <li key={note.id}>
                    <div>
                      <strong>{note.title.trim() || untitled}</strong>
                      <time aria-label="删除时间" dateTime={new Date(note.deletedAt).toISOString()}>
                        {new Date(note.deletedAt).toLocaleString("zh-CN")}
                      </time>
                    </div>
                    <div className="trash-actions">
                      <GalaxySurfaceButton type="button" disabled={busy} onClick={() => void changeTrash(note, "restore")}>恢复</GalaxySurfaceButton>
                      <GalaxySurfaceButton type="button" className="gx-btn-danger-subtle" disabled={busy}
                        onClick={() => setDialog({ kind: "purge-note", note })}>永久删除</GalaxySurfaceButton>
                    </div>
                  </li>
                ))}
              </ul>}
              </div>
            </main>
          ) : children}
          </ViewTransition>
        </div>

        {importOpen && (
          <ImportModal
            folders={folders}
            defaultFolderId={folderNames.has(filter) ? filter : null}
            onClose={() => setImportOpen(false)}
            onImported={handleImported}
          />
        )}

        {dialog?.kind === "delete-note" && (
          <GalaxyGlassModal
            title="删除笔记"
            subtitle={`「${titleOf(dialog.note)}」将移入回收站，7 天内可以恢复。`}
            onClose={closeDialog}
            footer={
              <>
                <GalaxySurfaceButton type="button" autoFocus onClick={closeDialog}>
                  取消
                </GalaxySurfaceButton>
                <GalaxyPrimaryButton
                  type="button"
                  className="gx-btn-danger"
                  disabled={busy}
                  onClick={() => void confirmDeleteNote(dialog.note)}
                >
                  <Trash2 size={14} />删除
                </GalaxyPrimaryButton>
              </>
            }
          >
            {dialogError && <p className="inline-error" role="alert">{dialogError}</p>}
          </GalaxyGlassModal>
        )}

        {dialog?.kind === "purge-note" && (
          <GalaxyGlassModal title="永久删除笔记"
            subtitle={`「${dialog.note.title.trim() || untitled}」将被永久删除，无法恢复。`}
            onClose={closeDialog}
            footer={<>
              <GalaxySurfaceButton type="button" autoFocus onClick={closeDialog}>取消</GalaxySurfaceButton>
              <GalaxyPrimaryButton type="button" className="gx-btn-danger" disabled={busy}
                onClick={() => void changeTrash(dialog.note, "delete")}>永久删除</GalaxyPrimaryButton>
            </>}>
            {dialogError && <p className="inline-error" role="alert">{dialogError}</p>}
          </GalaxyGlassModal>
        )}

        {dialog?.kind === "folder" && (
          <GalaxyGlassModal
            title={dialog.folder ? "重命名文件夹" : "新建文件夹"}
            subtitle="用文件夹给笔记分类，也可以直接拖动笔记放入对应文件夹。"
            onClose={closeDialog}
            footer={
              <>
                <GalaxySurfaceButton type="button" onClick={closeDialog}>
                  取消
                </GalaxySurfaceButton>
                <GalaxyPrimaryButton type="submit" form="mnotes-folder-form" disabled={busy}>
                  保存
                </GalaxyPrimaryButton>
              </>
            }
          >
            <form id="mnotes-folder-form" className="gx-modal-form" onSubmit={saveFolder}>
              <GalaxyInput
                type="text"
                aria-label="文件夹名称"
                placeholder="例如：Java 基础"
                maxLength={folderNameLimit}
                value={dialog.name}
                onChange={event => {
                  setDialog({ ...dialog, name: event.target.value });
                  setDialogError("");
                }}
                autoFocus
              />
              {dialogError && <p className="inline-error" role="alert">{dialogError}</p>}
            </form>
          </GalaxyGlassModal>
        )}

        {dialog?.kind === "delete-folder" && (
          <GalaxyGlassModal
            title="删除文件夹"
            subtitle={`「${dialog.folder.name}」将被删除，其中的 ${counts.get(dialog.folder.id) ?? 0} 篇笔记会保留并变为未分类。`}
            onClose={closeDialog}
            footer={
              <>
                <GalaxySurfaceButton type="button" autoFocus onClick={closeDialog}>
                  取消
                </GalaxySurfaceButton>
                <GalaxyPrimaryButton
                  type="button"
                  className="gx-btn-danger"
                  disabled={busy}
                  onClick={() => void confirmDeleteFolder(dialog.folder)}
                >
                  <Trash2 size={14} />删除
                </GalaxyPrimaryButton>
              </>
            }
          >
            {dialogError && <p className="inline-error" role="alert">{dialogError}</p>}
          </GalaxyGlassModal>
        )}

        {notes.error && (notes.draft || activeRoute !== "notes") && (
          <div className="gx-glass-toast toast" role="alert">
            {notes.error}
          </div>
        )}
      </div>
    </WorkspaceContext.Provider>
  );
}

export function NotesView() {
  const {
    notes,
    folders,
    assistant,
    setAssistant,
    tocOpen,
    setTocOpen,
    newNote,
    openImport,
    requestDeleteCurrentNote,
  } = useWorkspace();

  const lastSnapshotRef = useRef<PaperSnapshot | null>(null);
  const ghostSeqRef = useRef(0);
  const transitionRef = useRef<{ activeId: string; outgoing?: OutgoingPaper }>({ activeId: "" });

  if (transitionRef.current.activeId !== notes.active) {
    const prevId = transitionRef.current.activeId;
    const snap = lastSnapshotRef.current;
    const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const outgoing =
      !reduced && prevId && notes.active && snap && snap.id === prevId
        ? { ...snap, key: ++ghostSeqRef.current }
        : undefined;
    transitionRef.current = { activeId: notes.active, outgoing };
  }

  return (
    <div className="workspace-main">
      {notes.draft ? (
        <NoteEditor
          key={notes.active}
          note={notes.draft.note}
          folders={folders}
          saveStatus={notes.draft.status}
          saveError={notes.draft.saveError}
          switching={notes.requested !== notes.active}
          outgoing={transitionRef.current.outgoing}
          onSnapshot={snapshot => {
            lastSnapshotRef.current = snapshot;
          }}
          onChange={patch => notes.change(notes.active, patch)}
          isNoteCurrent={since => notes.isCurrent(notes.active, since)}
          onMove={folderId => void notes.move(notes.active, folderId)}
          onDelete={requestDeleteCurrentNote}
          onRetry={notes.retry}
          assistantOpen={assistant}
          setAssistantOpen={setAssistant}
          tocOpen={tocOpen}
          setTocOpen={setTocOpen}
          onFlushBeforeExport={notes.flushActive}
        />
      ) : (
        <main className="empty-workspace">
          <div className="empty-content">
            <span className="empty-icon">
              <BookOpen size={26} />
            </span>
            <h1>{notes.loading ? "正在读取笔记…" : notes.error || "开始写笔记"}</h1>
            {!notes.loading &&
              (notes.error ? (
                <GalaxySurfaceButton glass onClick={notes.retry}>
                  重新读取
                </GalaxySurfaceButton>
              ) : (
                <div className="empty-actions">
                  <GalaxyPrimaryButton onClick={newNote} disabled={notes.creating}>
                    <Plus size={16} /> 新建笔记
                  </GalaxyPrimaryButton>
                  <GalaxySurfaceButton onClick={openImport}>
                    <FileUp size={16} /> 导入笔记
                  </GalaxySurfaceButton>
                </div>
              ))}
          </div>
        </main>
      )}
    </div>
  );
}

export function DashboardView() {
  const { openNoteFromDashboard } = useWorkspace();
  return <Dashboard onOpen={openNoteFromDashboard} />;
}

// 桌面版隐藏了系统标题栏，在窗口顶部的拖动区里补上应用图标和名称。浏览器里不渲染。
const noSubscription = () => () => {};
function WindowTitle() {
  const desktop = useSyncExternalStore(noSubscription, () => !!window.mnotesDesktop, () => false);
  if (!desktop) return null;
  return <div className="window-title"><GalaxyBrandMark /><span>MNotes</span></div>;
}

export function SettingsView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { setProfile } = useWorkspace();
  const requested = searchParams.get("tab");
  const tab: SettingsTab = requested === "data" ? "about" : requested === "profile" || requested === "about" ? requested : "models";

  function handleTab(next: SettingsTab) {
    if (next === tab) return;
    router.push(next === "models" ? "/settings" : "/settings?tab=" + next);
  }

  return <Settings tab={tab} onTab={handleTab} onProfile={setProfile} />;
}
