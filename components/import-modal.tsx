"use client";

import { Check, CircleAlert, FileSpreadsheet, FileText, Folder as FolderIcon, Upload, X } from "lucide-react";
import { type ChangeEvent, type DragEvent, useRef, useState } from "react";
import { importAccept, importLimits, type Folder, type Note } from "@/lib/note";
import {
  GalaxyField,
  GalaxyGlassModal,
  GalaxyIconButton,
  GalaxyPrimaryButton,
  GalaxySelect,
  GalaxySurfaceButton,
} from "./galaxy-ui";

type QueuedFile = {
  key: string;
  file: File;
  error?: string;
  done?: boolean;
};

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fileBadge(name: string) {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  if (ext === "xlsx" || ext === "xls" || ext === "csv") return { label: "EXCEL", spreadsheet: true };
  if (ext === "docx" || ext === "doc") return { label: "WORD", spreadsheet: false };
  if (ext === "pdf") return { label: "PDF", spreadsheet: false };
  if (ext === "md" || ext === "markdown") return { label: "MD", spreadsheet: false };
  return { label: (ext || "FILE").slice(0, 5).toUpperCase(), spreadsheet: false };
}

export function ImportModal({
  folders,
  defaultFolderId,
  onClose,
  onImported,
}: {
  folders: Folder[];
  defaultFolderId: string | null;
  onClose: () => void;
  onImported: (notes: Note[], folderId: string | null) => void;
}) {
  const [folderId, setFolderId] = useState<string>(defaultFolderId ?? "");
  const [queue, setQueue] = useState<QueuedFile[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number }>();
  const [summaryError, setSummaryError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  function addFiles(list: FileList | File[]) {
    const incoming = Array.from(list);
    if (!incoming.length) return;
    setSummaryError("");
    setQueue(current => {
      const seen = new Set(current.map(item => item.key));
      const next = [...current];
      for (const file of incoming) {
        if (next.length >= importLimits.maxFiles) {
          setSummaryError(`单次最多可排队 ${importLimits.maxFiles} 个文件。`);
          break;
        }
        const key = `${file.name}:${file.size}:${file.lastModified}`;
        if (!seen.has(key)) {
          seen.add(key);
          next.push({ key, file });
        }
      }
      return next;
    });
  }

  function onFileInput(event: ChangeEvent<HTMLInputElement>) {
    if (event.target.files) addFiles(event.target.files);
    event.target.value = "";
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragOver(false);
    if (running) return;
    if (event.dataTransfer.files?.length) addFiles(event.dataTransfer.files);
  }

  async function startImport() {
    const pending = queue.filter(item => !item.done);
    if (!pending.length || running) return;
    setRunning(true);
    setSummaryError("");
    setProgress({ done: 0, total: pending.length });

    const created: Note[] = [];
    const nextState = new Map<string, { done?: boolean; error?: string }>();
    const targetFolder = folderId || null;

    for (let index = 0; index < pending.length; index++) {
      const item = pending[index];
      const form = new FormData();
      if (targetFolder) form.append("folderId", targetFolder);
      form.append("files", item.file);

      try {
        const response = await fetch("/api/notes/import", { method: "POST", body: form });
        const data = (await response.json()) as {
          imported?: Note[];
          errors?: { name: string; error: string }[];
          error?: string;
        };
        if (response.ok && data.imported?.length) {
          created.push(...data.imported);
          nextState.set(item.key, { done: true });
        } else {
          const reason = data.errors?.[0]?.error || data.error || "导入失败，请检查文件格式。";
          nextState.set(item.key, { error: reason });
        }
      } catch {
        nextState.set(item.key, { error: "网络请求失败，请重试。" });
      }
      setProgress({ done: index + 1, total: pending.length });
      setQueue(current =>
        current.map(entry => {
          const patch = nextState.get(entry.key);
          return patch ? { ...entry, ...patch } : entry;
        }),
      );
    }

    setRunning(false);
    setProgress(undefined);

    if (created.length) {
      onImported(created, targetFolder);
    }
    const failedCount = [...nextState.values()].filter(v => v.error).length;
    if (failedCount === 0) {
      onClose();
    } else {
      setQueue(current => current.filter(entry => !nextState.get(entry.key)?.done));
      setSummaryError(
        created.length
          ? `已成功导入 ${created.length} 篇笔记，其余 ${failedCount} 个文件导入失败。`
          : `有 ${failedCount} 个文件导入失败，请查看原因。`,
      );
    }
  }

  const pendingCount = queue.filter(item => !item.done).length;
  const folderOptions = [
    { value: "", label: "未分类" },
    ...folders.map(folder => ({ value: folder.id, label: folder.name })),
  ];

  return (
    <GalaxyGlassModal
      title="导入笔记"
      subtitle="支持单文件或批量导入 Markdown (.md)、PDF (.pdf)、Word (.docx/.doc)、Excel (.xlsx/.xls/.csv)，Excel 数据会自动填充为可编辑表格。"
      onClose={() => !running && onClose()}
      className="import-modal"
      footer={
        <>
          {queue.length > 0 && !running && (
            <GalaxySurfaceButton type="button" className="gx-footer-start" onClick={() => { setQueue([]); setSummaryError(""); }}>
              清空列表
            </GalaxySurfaceButton>
          )}
          <GalaxySurfaceButton type="button" disabled={running} onClick={onClose}>
            取消
          </GalaxySurfaceButton>
          <GalaxyPrimaryButton type="button" disabled={!pendingCount || running} onClick={() => void startImport()}>
            {running && progress
              ? `正在导入 (${progress.done}/${progress.total})…`
              : pendingCount > 1
                ? `批量导入 (${pendingCount} 个文件)`
                : "开始导入"}
          </GalaxyPrimaryButton>
        </>
      }
    >
      <div className="import-controls">
        <GalaxyField label="导入到文件夹">
          <GalaxySelect
            value={folderId}
            options={folderOptions}
            icon={<FolderIcon size={14} />}
            disabled={running}
            onChange={setFolderId}
          />
        </GalaxyField>
      </div>

      <div
        className="import-dropzone"
        data-drag-over={dragOver || undefined}
        onDragOver={event => {
          event.preventDefault();
          if (!running) setDragOver(true);
        }}
        onDragLeave={event => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOver(false);
        }}
        onDrop={onDrop}
        onClick={() => !running && inputRef.current?.click()}
      >
        <span className="import-dropzone-icon" aria-hidden="true">
          <Upload size={20} />
        </span>
        <div className="import-dropzone-text">
          <strong>点击选择文件，或将多个文件拖入此处批量导入</strong>
          <span>支持 .md · .pdf · .docx / .doc · .xlsx / .xls / .csv（单文件 ≤ 20 MB，单次最多 {importLimits.maxFiles} 个）</span>
        </div>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={importAccept}
          hidden
          aria-label="选择导入文件"
          disabled={running}
          onChange={onFileInput}
        />
      </div>

      {queue.length > 0 && (
        <ul className="import-file-list" aria-label="待导入文件列表">
          {queue.map(item => {
            const badge = fileBadge(item.file.name);
            return (
              <li key={item.key} className="import-file-row" data-error={Boolean(item.error) || undefined}>
                <span className="import-file-icon" aria-hidden="true">
                  {badge.spreadsheet ? <FileSpreadsheet size={16} /> : <FileText size={16} />}
                </span>
                <div className="import-file-meta">
                  <div className="import-file-title">
                    <strong>{item.file.name}</strong>
                    <span className="import-format-badge">{badge.label}</span>
                  </div>
                  <small>
                    {formatBytes(item.file.size)}
                    {item.error ? ` · ${item.error}` : item.done ? " · 已导入" : ""}
                  </small>
                </div>
                {item.done ? (
                  <span className="import-status-ok" aria-label="已导入"><Check size={15} /></span>
                ) : item.error ? (
                  <span className="import-status-err" aria-label="导入失败"><CircleAlert size={15} /></span>
                ) : null}
                {!running && (
                  <GalaxyIconButton
                    type="button"
                    className="import-file-remove"
                    aria-label={`移除 ${item.file.name}`}
                    title="移除文件"
                    onClick={() => setQueue(current => current.filter(entry => entry.key !== item.key))}
                  >
                    <X size={14} />
                  </GalaxyIconButton>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {summaryError && <p className="inline-error" role="alert">{summaryError}</p>}
    </GalaxyGlassModal>
  );
}
