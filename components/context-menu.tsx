import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export type MenuPoint = { x: number; y: number };
export function ContextMenu({ point, close, children }: { point: MenuPoint; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(point);
  useLayoutEffect(() => {
    const fit = () => {
      const rect = ref.current!.getBoundingClientRect();
      setPos({ x: Math.max(6, Math.min(point.x, innerWidth - rect.width - 6)), y: Math.max(6, Math.min(point.y, innerHeight - rect.height - 6)) });
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, [point]);
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node) && !(event.target as Element).closest(".note-color-panel")) close(); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); close(); } };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("pointerdown", outside, true); document.removeEventListener("keydown", key, true); };
  }, [close]);
  return createPortal(<div className="note-context" role="menu" ref={ref} style={{ left: pos.x, top: pos.y }}
    onMouseDown={e => { if (ref.current?.contains(e.target as Node)) e.preventDefault(); }} onContextMenu={e => e.preventDefault()}>{children}</div>, document.body);
}

export function ClipboardItems({ selected, editable, close, paste }: { selected: boolean; editable: boolean; close: () => void; paste?: () => Promise<void> }) {
  const [error, setError] = useState("");
  async function run(action: "copy" | "cut" | "paste" | "selectAll") {
    try {
      if (window.mnotesDesktop) await window.mnotesDesktop.edit(action);
      else if (action === "paste" && paste) await paste();
      else if (!document.execCommand(action)) throw new Error();
      close();
    } catch { setError("剪贴板访问失败，请检查剪贴板权限。"); }
  }
  return <><div className="note-context-row">
    {editable && <button disabled={!selected} onClick={() => void run("cut")}>剪切</button>}
    <button disabled={!selected} onClick={() => void run("copy")}>复制</button>
    {editable && <><button onClick={() => void run("paste")}>粘贴</button><button onClick={() => void run("selectAll")}>全选</button></>}
  </div>{error && <small role="alert">{error}</small>}</>;
}
