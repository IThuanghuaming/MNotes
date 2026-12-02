"use client";

import { Check, ChevronDown, Search, UserRound, X } from "lucide-react";
import {
  type ButtonHTMLAttributes,
  type ComponentPropsWithRef,
  type InputHTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import brandIcon from "../desktop/assets/icon.png";

/*
 * Reusable UI primitives adapted from https://github.com/uiverse-io/galaxy (MIT License):
 * - GalaxyPrimaryButton: tactile minimalist dark button
 * - GalaxySurfaceButton: clean crisp surface / frosted trigger button
 * - GalaxyIconButton: optically centered icon button
 * - GalaxySelect: custom glass dropdown replacing native <select>
 * - GalaxySearchInput: clean search input with instant clear
 * - GalaxyStatusLoader: minimalist sliding shimmer status pill
 * - GalaxyGlassModal / GalaxyGlassPopover: frosted-glass floating surfaces
 */

export function GalaxyBrandMark() {
  return <img className="brand-mark" src={brandIcon.src} width={28} height={28} alt="" />;
}

export function GalaxyInput({ className = "", inline, ...props }: ComponentPropsWithRef<"input"> & { inline?: boolean }) {
  return <input className={`${inline ? "gx-input-inline" : "gx-input"} ${className}`.trim()} {...props} />;
}

export function GalaxyTextarea({ className = "", inline, ...props }: ComponentPropsWithRef<"textarea"> & { inline?: boolean }) {
  return <textarea className={`${inline ? "gx-input-inline" : "gx-textarea"} ${className}`.trim()} {...props} />;
}

export function GalaxyCheckbox(props: Omit<ComponentPropsWithRef<"input">, "type">) {
  return <span className="gx-checkbox"><input {...props} type="checkbox" /><Check size={13} aria-hidden="true" /></span>;
}

export function GalaxyPrimaryButton({ className = "", children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button className={`gx-btn gx-btn-primary ${className}`.trim()} {...props}>
      {children}
    </button>
  );
}

export function GalaxySurfaceButton({
  active,
  glass,
  className = "",
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean; glass?: boolean }) {
  return (
    <button
      className={`gx-btn gx-btn-surface ${glass ? "gx-btn-glass" : ""} ${className}`.trim()}
      data-active={active || undefined}
      {...props}
    >
      {children}
    </button>
  );
}

export function GalaxyIconButton({
  active,
  glass,
  className = "",
  children,
  ...props
}: ComponentPropsWithRef<"button"> & { active?: boolean; glass?: boolean }) {
  return (
    <button
      className={`gx-btn gx-icon-btn ${glass ? "gx-btn-glass" : ""} ${className}`.trim()}
      data-active={active || undefined}
      {...props}
    >
      {children}
    </button>
  );
}

export function GalaxySearchInput({
  value,
  onClear,
  className = "",
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & { value: string; onClear?: () => void }) {
  return (
    <label className={`gx-search ${className}`.trim()}>
      <Search size={15} className="gx-search-icon" aria-hidden="true" />
      <input type="search" value={value} {...props} />
      {value && onClear && (
        <button
          type="button"
          className="gx-search-clear"
          aria-label="清空搜索"
          title="清空搜索"
          onClick={event => {
            event.preventDefault();
            onClear();
          }}
        >
          <X size={12} />
        </button>
      )}
    </label>
  );
}

export type SelectOption<T extends string = string> = {
  value: T;
  label: string;
  description?: string;
};

export function GalaxySelect<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  placeholder,
  searchable,
  searchPlaceholder = "搜索选项…",
  emptyText = "没有匹配的选项",
  icon,
  size = "md",
  disabled,
  className = "",
}: {
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  ariaLabel?: string;
  placeholder?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  emptyText?: string;
  icon?: ReactNode;
  size?: "sm" | "md";
  disabled?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [focusIndex, setFocusIndex] = useState(-1);
  const [coords, setCoords] = useState<{ top: number; left: number; minWidth: number; flip: boolean }>();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listboxId = useId();

  const exactOption = options.find(item => item.value === value);
  const displayLabel = exactOption?.label ?? (value || placeholder || options[0]?.label || "");

  const keyword = searchable ? query.trim().toLowerCase() : "";
  const filtered = keyword
    ? options.filter(
        item =>
          item.label.toLowerCase().includes(keyword) ||
          item.value.toLowerCase().includes(keyword) ||
          Boolean(item.description?.toLowerCase().includes(keyword)),
      )
    : options;
  const activeOption = open && filtered[focusIndex] ? `${listboxId}-${focusIndex}` : undefined;

  function updateCoords() {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const estimatedHeight = Math.min(filtered.length * 36 + (searchable ? 52 : 12), 300);
    const spaceBelow = window.innerHeight - rect.bottom;
    const flip = spaceBelow < estimatedHeight + 12 && rect.top > spaceBelow;
    const minWidth = Math.max(Math.round(rect.width), 156);
    const left = Math.max(8, Math.min(Math.round(rect.left), window.innerWidth - minWidth - 8));
    setCoords({
      top: flip ? Math.round(rect.top - 6) : Math.round(rect.bottom + 6),
      left,
      minWidth,
      flip,
    });
  }

  useLayoutEffect(() => {
    if (!open) return;
    updateCoords();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, filtered.length, searchable]);

  useEffect(() => {
    if (!open) return;
    if (searchable) {
      requestAnimationFrame(() => searchInputRef.current?.focus());
    }
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onViewportChange = () => updateCoords();
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, searchable]);

  function openMenu() {
    if (disabled) return;
    setQuery("");
    const currentIdx = options.findIndex(item => item.value === value);
    setFocusIndex(currentIdx >= 0 ? currentIdx : 0);
    setOpen(true);
  }

  function pick(next: T) {
    setOpen(false);
    setQuery("");
    if (next !== value) onChange(next);
  }

  function navigateList(event: ReactKeyboardEvent<HTMLElement>) {
    if (!filtered.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setFocusIndex(prev => (prev + 1) % filtered.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setFocusIndex(prev => (prev - 1 + filtered.length) % filtered.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const chosen = filtered[Math.max(0, Math.min(focusIndex, filtered.length - 1))];
      if (chosen) pick(chosen.value);
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  }

  function handleTriggerKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;
    if (!open) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openMenu();
      }
      return;
    }
    if (event.key === " " && !searchable) {
      event.preventDefault();
      const chosen = filtered[Math.max(0, Math.min(focusIndex, filtered.length - 1))];
      if (chosen) pick(chosen.value);
      return;
    }
    navigateList(event);
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={activeOption}
        disabled={disabled}
        data-size={size}
        data-open={open || undefined}
        data-placeholder={!exactOption && !value && Boolean(placeholder) ? "true" : undefined}
        className={`gx-select-trigger ${className}`.trim()}
        onMouseDown={event => {
          // 保持编辑器选区不丢失（如标题下拉切换）
          if (size === "sm") event.preventDefault();
        }}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={handleTriggerKeyDown}
      >
        {icon && <span className="gx-select-icon" aria-hidden="true">{icon}</span>}
        <span className="gx-select-value">{displayLabel}</span>
        <ChevronDown size={14} className="gx-select-chevron" aria-hidden="true" />
      </button>
      {open && coords && typeof document !== "undefined" && createPortal(
        <div
          ref={menuRef}
          className="gx-select-menu"
          data-flip={coords.flip || undefined}
          style={{
            top: coords.top,
            left: coords.left,
            minWidth: coords.minWidth,
          }}
        >
          {searchable && (
            <div className="gx-select-search">
              <Search size={14} aria-hidden="true" />
              <input
                ref={searchInputRef}
                type="search"
                aria-label={searchPlaceholder}
                aria-controls={listboxId}
                aria-activedescendant={activeOption}
                placeholder={searchPlaceholder}
                value={query}
                onChange={event => {
                  setQuery(event.target.value);
                  setFocusIndex(0);
                }}
                onKeyDown={navigateList}
              />
            </div>
          )}
          <div id={listboxId} role="listbox" aria-label={ariaLabel} className="gx-select-options">
            {filtered.length > 0 ? (
              filtered.map((option, idx) => {
                const selected = option.value === value;
                const focused = idx === focusIndex;
                return (
                  <button
                    id={`${listboxId}-${idx}`}
                    key={option.value || "__empty__"}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    data-selected={selected || undefined}
                    data-focused={focused || undefined}
                    className="gx-select-option"
                    onMouseEnter={() => setFocusIndex(idx)}
                    onMouseDown={event => event.preventDefault()}
                    onClick={event => {
                      event.stopPropagation();
                      pick(option.value);
                    }}
                  >
                    <span className="gx-select-option-text">
                      <span>{option.label}</span>
                      {option.description && <small>{option.description}</small>}
                    </span>
                    <span className="gx-select-check" aria-hidden="true">
                      {selected && <Check size={14} />}
                    </span>
                  </button>
                );
              })
            ) : (
              <p className="gx-select-empty">{emptyText}</p>
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

export function GalaxyStatusLoader({ label }: { label: string }) {
  return (
    <div className="gx-loader-status" role="status">
      <span className="gx-loader-track" aria-hidden="true">
        <i />
      </span>
      <span>{label}</span>
    </div>
  );
}

export function GalaxyGlassModal({
  title,
  subtitle,
  onClose,
  footer,
  dialog,
  className = "",
  children,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  footer?: ReactNode;
  dialog?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && panel.current === Array.from(document.querySelectorAll(".gx-glass-modal")).at(-1)) {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div
      className="gx-modal-backdrop"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panel}
        className={`gx-glass-modal ${className}`.trim()}
        role={dialog ? "dialog" : "group"}
        aria-modal={dialog || undefined}
        aria-label={title}
        onKeyDown={dialog ? event => {
          if (event.key !== "Tab") return;
          const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button, input, select, textarea, [tabindex]"))
            .filter(element => element.tabIndex >= 0 && !element.matches(":disabled") && element.getClientRects().length > 0);
          const edge = event.shiftKey ? items[0] : items.at(-1);
          if (document.activeElement !== edge) return;
          event.preventDefault();
          (event.shiftKey ? items.at(-1) : items[0])?.focus();
        } : undefined}
      >
        <header className="gx-modal-header">
          <div className="gx-modal-heading">
            <h3>{title}</h3>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <GalaxyIconButton type="button" glass aria-label="关闭弹窗" title="关闭弹窗" onClick={onClose}>
            <X size={16} />
          </GalaxyIconButton>
        </header>
        <div className="gx-modal-body">{children}</div>
        {footer && <footer className="gx-modal-footer">{footer}</footer>}
      </div>
    </div>
  );
}

export function GalaxyGlassPopover({
  title,
  onClose,
  closeLabel = "关闭",
  closeDisabled,
  className = "",
  children,
}: {
  title: string;
  onClose?: () => void;
  closeLabel?: string;
  closeDisabled?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`gx-glass-popover ${className}`.trim()}>
      <div className="gx-popover-header">
        <span>{title}</span>
        {onClose && (
          <GalaxyIconButton
            type="button"
            className="gx-popover-close"
            aria-label={closeLabel}
            title={closeLabel}
            disabled={closeDisabled}
            onClick={onClose}
          >
            <X size={14} />
          </GalaxyIconButton>
        )}
      </div>
      {children}
    </div>
  );
}

export function GalaxySegmented<T extends string>({ label, value, options, onChange, descriptionId }: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  descriptionId?: string;
}) {
  return (
    <div className="gx-segmented" role="group" aria-label={label} aria-describedby={descriptionId}>
      {options.map(option => (
        <button key={option.value} type="button" aria-pressed={option.value === value} onClick={() => onChange(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function GalaxyField({ label, hint, className = "", children }: {
  label: string;
  hint?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <label className={`gx-field ${className}`.trim()}>
      <span className="gx-field-label">{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

export function GalaxyAvatar({ name, src, size = 32 }: { name: string; src: string; size?: number }) {
  const initial = Array.from(name.trim())[0]?.toUpperCase();
  const [failedSrc, setFailedSrc] = useState("");
  return (
    <span className="gx-avatar" style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }} aria-hidden="true">
      {src && src !== failedSrc
        ? <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailedSrc(src)} />
        : initial ?? <UserRound size={Math.round(size * 0.54)} />}
    </span>
  );
}
