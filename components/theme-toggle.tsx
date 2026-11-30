"use client";

import { useEffect, useId, useState } from "react";

export type ThemeMode = "light" | "dark";

const themeStorageKey = "mnotes:theme";

function applyThemeToDom(theme: ThemeMode, animate: boolean) {
  const root = document.documentElement;
  if (animate && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    root.classList.add("theme-transition");
    window.setTimeout(() => root.classList.remove("theme-transition"), 360);
  }
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
}

export function ThemeToggle() {
  const inputId = useId();
  const [theme, setTheme] = useState<ThemeMode>("light");
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    const resolveCurrent = (): ThemeMode => {
      if (document.documentElement.dataset.theme === "dark") return "dark";
      if (document.documentElement.dataset.theme === "light") return "light";
      try {
        const stored = localStorage.getItem(themeStorageKey);
        if (stored === "dark" || stored === "light") return stored;
      } catch {}
      return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    };

    const initial = resolveCurrent();
    setTheme(initial);
    applyThemeToDom(initial, false);
    setMounted(true);

    // 未手动固定主题时，实时跟随系统深浅色切换
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onMediaChange = (event: MediaQueryListEvent) => {
      try {
        const stored = localStorage.getItem(themeStorageKey);
        if (stored === "dark" || stored === "light") return;
      } catch {}
      const next: ThemeMode = event.matches ? "dark" : "light";
      setTheme(next);
      applyThemeToDom(next, true);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === themeStorageKey && (event.newValue === "dark" || event.newValue === "light")) {
        setTheme(event.newValue);
        applyThemeToDom(event.newValue, true);
      }
    };

    media.addEventListener("change", onMediaChange);
    window.addEventListener("storage", onStorage);
    return () => {
      media.removeEventListener("change", onMediaChange);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const isDark = theme === "dark";

  function toggleTheme(nextDark: boolean) {
    const next: ThemeMode = nextDark ? "dark" : "light";
    setTheme(next);
    try {
      localStorage.setItem(themeStorageKey, next);
    } catch {}
    applyThemeToDom(next, true);
  }

  return (
    <div
      className="bn-theme-switch"
      data-ready={mounted || undefined}
      title={isDark ? "切换为浅色模式" : "切换为深色模式"}
    >
      <input
        id={inputId}
        type="checkbox"
        role="switch"
        aria-label="深色模式"
        aria-checked={isDark}
        checked={isDark}
        onChange={event => toggleTheme(event.target.checked)}
      />
      <label htmlFor={inputId} className="bn-toggle">
        <span className="bn-toggle__handler" aria-hidden="true">
          <span className="bn-crater bn-crater--1" />
          <span className="bn-crater bn-crater--2" />
          <span className="bn-crater bn-crater--3" />
        </span>
        <span className="bn-star bn-star--1" aria-hidden="true" />
        <span className="bn-star bn-star--2" aria-hidden="true" />
        <span className="bn-star bn-star--3" aria-hidden="true" />
        <span className="bn-star bn-star--4" aria-hidden="true" />
        <span className="bn-star bn-star--5" aria-hidden="true" />
        <span className="bn-star bn-star--6" aria-hidden="true" />
      </label>
    </div>
  );
}
