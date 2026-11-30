import { useLayoutEffect, useRef } from "react";

export function useContentTransition<T extends HTMLElement>(content: unknown, resetScroll = false) {
  const ref = useRef<T>(null);
  const previous = useRef(content);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || Object.is(previous.current, content)) return;
    const hadContent = previous.current !== undefined;
    previous.current = content;
    if (resetScroll) element.scrollTop = 0;
    if (!hadContent || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const style = getComputedStyle(element);
    const duration = style.getPropertyValue("--content-duration").trim();
    const durationMs = parseFloat(duration) * (duration.endsWith("ms") ? 1 : 1000);
    const animation = element.animate(
      [{ opacity: 0.8, transform: "translateY(5px)" }, { opacity: 1, transform: "none" }],
      { duration: durationMs, easing: style.getPropertyValue("--ease").trim() },
    );
    return () => animation.cancel();
  }, [content, resetScroll]);

  return ref;
}
