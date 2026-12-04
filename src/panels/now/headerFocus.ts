import { type FocusEvent, useRef } from "react";

/**
 * The group header focus rests on. A group whose last row leaves, such as
 * Waiting on others when its wait ends, unmounts its header too, and the
 * row-only recovery in panel.tsx cannot see that focus fell to the page.
 */
export function useHeaderFocus() {
  const header = useRef<HTMLElement | null>(null);
  return {
    onFocus(event: FocusEvent<HTMLElement>) {
      const target = event.target as HTMLElement;
      header.current = target.matches("[data-now-group-header]") ? target : null;
    },
    /** Whether the focused header left the page and focus fell to it; it forgets the header then. */
    gone(active: Element | null): boolean {
      if (!header.current || header.current.isConnected || (active && active !== document.body))
        return false;
      header.current = null;
      return true;
    },
  };
}
