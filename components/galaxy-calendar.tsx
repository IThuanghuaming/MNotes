"use client";

import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { type KeyboardEvent, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { GalaxyField, GalaxyGlassModal, GalaxyIconButton, GalaxyInput, GalaxyPrimaryButton, GalaxySurfaceButton } from "./galaxy-ui";

export type DateRange = { start: string; end: string };
type CalendarValue = { start: string; end?: string; time?: string };

const daysOfWeek = ["一", "二", "三", "四", "五", "六", "日"];
const monthLabel = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long" });
const clockPattern = /^([01]\d|2[0-3]):[0-5]\d$/;
const arrowSteps: Partial<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

export function dayKey(day: Date) {
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
}

function moveDay(day: Date, offset: number) {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + offset);
}

function moveMonth(day: Date, offset: number) {
  const first = new Date(day.getFullYear(), day.getMonth() + offset, 1);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  first.setDate(Math.min(day.getDate(), last));
  return first;
}

function CalendarField({ label, range, value, onChange }: {
  label: string;
  range?: boolean;
  value?: CalendarValue;
  onChange: (value: CalendarValue | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<CalendarValue>();
  const [cursor, setCursor] = useState(() => new Date());
  const trigger = useRef<HTMLButtonElement>(null);
  const valueId = useId();
  const calendar = useRef<HTMLDivElement>(null);
  const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const leadingDays = (first.getDay() + 6) % 7;
  const count = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const cells = Array.from({ length: Math.ceil((count + leadingDays) / 7) * 7 }, (_, index) => moveDay(first, index - leadingDays));
  const cursorKey = dayKey(cursor);

  function focusDate(day: Date) {
    requestAnimationFrame(() => calendar.current?.querySelector<HTMLButtonElement>(`[data-day="${dayKey(day)}"]`)?.focus());
  }

  function show() {
    const initial = value ? new Date(value.start + "T00:00:00") : new Date();
    const day = Number.isNaN(initial.getTime()) ? new Date() : initial;
    setDraft(value);
    setCursor(day);
    setOpen(true);
    focusDate(day);
  }

  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  function choose(day: Date) {
    const key = dayKey(day);
    setCursor(day);
    if (!range) setDraft({ start: key, time: draft?.time ?? "00:00" });
    else if (!draft?.start || draft.end) setDraft({ start: key });
    else setDraft(key < draft.start ? { start: key, end: draft.start } : { start: draft.start, end: key });
  }

  function navigate(event: KeyboardEvent<HTMLButtonElement>, day: Date) {
    const offset = arrowSteps[event.key];
    let next: Date;
    if (offset !== undefined) next = moveDay(day, offset);
    else if (event.key === "Home" || event.key === "End") {
      const weekday = (day.getDay() + 6) % 7;
      next = moveDay(day, event.key === "Home" ? -weekday : 6 - weekday);
    } else if (event.key === "PageUp" || event.key === "PageDown") {
      next = moveMonth(day, (event.key === "PageUp" ? -1 : 1) * (event.shiftKey ? 12 : 1));
    } else return;
    event.preventDefault();
    setCursor(next);
    focusDate(next);
  }

  const confirmedLabel = value && (range ? `${value.start} 至 ${value.end}` : `${value.start} ${value.time}`);
  const canConfirm = draft ? (range ? Boolean(draft.end) : clockPattern.test(draft.time ?? "")) : Boolean(value);
  return (
    <>
      <button ref={trigger} type="button" className="gx-select-trigger gx-calendar-trigger" aria-label={label}
        aria-haspopup="dialog" aria-expanded={open} aria-describedby={valueId} data-placeholder={!value || undefined} onClick={show}>
        <CalendarDays size={16} aria-hidden="true" />
        <span className="gx-select-value" id={valueId}>{confirmedLabel || (range ? "选择日期范围" : "选择日期和时间")}</span>
        <ChevronRight size={14} aria-hidden="true" />
      </button>
      {open && createPortal(
        <GalaxyGlassModal dialog className="gx-calendar-dialog" title={label} onClose={close}
          footer={<>
            <GalaxySurfaceButton className="gx-footer-start" type="button" disabled={!draft} onClick={() => setDraft(undefined)}>清除</GalaxySurfaceButton>
            <GalaxySurfaceButton type="button" onClick={close}>取消</GalaxySurfaceButton>
            <GalaxyPrimaryButton type="button" disabled={!canConfirm} onClick={() => { onChange(draft); close(); }}>确认</GalaxyPrimaryButton>
          </>}>
          <p className="gx-calendar-selection" aria-live="polite">{range
            ? draft?.end ? `${draft.start} 至 ${draft.end}` : draft?.start ? `${draft.start} · 请选择结束日期` : "请选择开始和结束日期"
            : draft?.start ?? "请选择日期"}</p>
          <div className="gx-calendar-month">
            <GalaxyIconButton type="button" aria-label="上个月" onClick={() => setCursor(moveMonth(cursor, -1))}><ChevronLeft size={18} /></GalaxyIconButton>
            <strong aria-live="polite">{monthLabel.format(first)}</strong>
            <GalaxyIconButton type="button" aria-label="下个月" onClick={() => setCursor(moveMonth(cursor, 1))}><ChevronRight size={18} /></GalaxyIconButton>
          </div>
          <div className="gx-calendar-grid" ref={calendar} role="group" aria-label="日历日期">
            {daysOfWeek.map(day => <span className="gx-calendar-weekday" aria-hidden="true" key={day}>{day}</span>)}
            {cells.map(day => {
              const key = dayKey(day);
              const disabled = day.getMonth() !== cursor.getMonth();
              const endpoint = key === draft?.start || key === draft?.end;
              const within = !!draft?.end && draft.start < key && key < draft.end;
              return <button type="button" key={key} data-day={key} className="gx-calendar-day" aria-label={key}
                aria-pressed={endpoint} data-in-range={within || undefined} disabled={disabled}
                tabIndex={!disabled && key === cursorKey ? 0 : -1}
                onClick={() => choose(day)} onKeyDown={event => navigate(event, day)}>{day.getDate()}</button>;
            })}
          </div>
          {!range && draft?.start && <GalaxyField label="时间（24 小时制）">
            <GalaxyInput placeholder="HH:mm" maxLength={5} value={draft.time ?? ""} aria-invalid={!clockPattern.test(draft.time ?? "")}
              onChange={event => setDraft({ ...draft, time: event.target.value })} />
          </GalaxyField>}
        </GalaxyGlassModal>, document.body,
      )}
    </>
  );
}

export function GalaxyDateRange({ label, value, onChange }: { label: string; value?: DateRange; onChange: (value: DateRange | undefined) => void }) {
  return <CalendarField label={label} range value={value} onChange={next => onChange(next?.end ? { start: next.start, end: next.end } : undefined)} />;
}

export function GalaxyDateTime({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const [start, time] = value.split("T");
  return <CalendarField label={label} value={start ? { start, time } : undefined}
    onChange={next => onChange(next ? `${next.start}T${next.time}` : "")} />;
}
