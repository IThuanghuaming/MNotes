"use client";

import { Baseline, Highlighter } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { GalaxyIconButton, GalaxyInput, GalaxySurfaceButton } from "./galaxy-ui";

const foreground = [
  ["蓝色", "#1d4ed8", "#93c5fd"], ["绿色", "#166534", "#86efac"], ["紫色", "#6d28d9", "#c4b5fd"],
  ["红色", "#b91c1c", "#fca5a5"], ["棕色", "#92400e", "#fcd34d"], ["灰色", "#475569", "#cbd5e1"],
];
const backgrounds = [
  ["黄色", "#fef3c7", "#594516"], ["蓝色", "#dbeafe", "#254562"], ["绿色", "#dcfce7", "#244a38"],
  ["粉色", "#fce7f3", "#5a3650"], ["紫色", "#ede9fe", "#483c66"], ["灰色", "#e2e8f0", "#384150"],
];

export function NoteColorPicker({ background = false, color, disabled, onColor }: {
  background?: boolean; color?: string; disabled?: boolean; onColor: (value: string | null) => void;
}) {
  const label = background ? "背景高亮" : "文字颜色";
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const [custom, setCustom] = useState("");
  const [dark, setDark] = useState(false);
  const valid = /^#[\da-f]{6}$/i.test(custom.trim());

  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const rect = button.current.getBoundingClientRect();
    const width = panel.current?.offsetWidth ?? 260;
    const height = panel.current?.offsetHeight ?? 172;
    setPosition({
      left: Math.max(8, Math.min(rect.left, innerWidth - width - 8)),
      top: rect.bottom + height + 16 > innerHeight ? Math.max(8, rect.top - height - 8) : rect.bottom + 8,
    });
    panel.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as globalThis.Node;
      if (!button.current?.contains(target) && !panel.current?.contains(target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
      button.current?.focus();
    };
    const close = () => setOpen(false);
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", escape, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", escape, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  function apply(value: string | null) {
    setOpen(false);
    onColor(value);
  }
  const Icon = background ? Highlighter : Baseline;
  return <>
    <GalaxyIconButton ref={button} className="format-button" title={label} aria-label={label}
      aria-haspopup="dialog" aria-expanded={open} disabled={disabled} active={!!color}
      onMouseDown={event => event.preventDefault()}
      onClick={() => {
        setDark(document.documentElement.dataset.theme === "dark");
        setCustom(color ?? "");
        setOpen(value => !value);
      }}>
      <Icon size={16} />
    </GalaxyIconButton>
    {open && createPortal(
      <div className="gx-card note-color-panel" ref={panel} role="dialog" aria-label={label + "选色"}
        style={position}>
        <div className="note-color-swatches" role="group" aria-label="常用色">
          {(background ? backgrounds : foreground).map(([name, light, darkColor]) => {
            const value = dark ? darkColor : light;
            return <button key={name} type="button" className="note-color-swatch" title={name} aria-label={name}
              style={{ backgroundColor: value }} aria-pressed={value.toLowerCase() === color?.toLowerCase()}
              onClick={() => apply(value)} />;
          })}
        </div>
        <form className="note-color-custom" onSubmit={event => { event.preventDefault(); if (valid) apply(custom.trim()); }}>
          <GalaxyInput aria-label={"自定义" + label} title="输入十六进制颜色" value={custom}
            placeholder="#2563EB" maxLength={7} onChange={event => setCustom(event.target.value)} />
          <GalaxySurfaceButton type="submit" disabled={!valid}>应用</GalaxySurfaceButton>
        </form>
        <GalaxySurfaceButton type="button" className="note-color-clear" onClick={() => apply(null)}>清除{label}</GalaxySurfaceButton>
      </div>, document.body,
    )}
  </>;
}
