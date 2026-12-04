import { type FocusEvent, useRef } from "react";

type Header = { isConnected: boolean; matches(selector: string): boolean };

/**
 * The group header focus rests on. A group whose last row leaves, such as
 * Waiting on others when its wait ends, unmounts its header too, and the
 * row-only recovery in panel.tsx cannot see that focus fell to the page.
 * Only a header that left the page counts: one focus moved off by an
 * ordinary blur is forgotten, so a later removal never takes focus back.
 */
export class HeaderFocus {
  private header: Header | null = null;

  focused(target: Header): void {
    this.header = target.matches("[data-now-group-header]") ? target : null;
  }

  /** A blur of a header still on the page is the person's own move; one from a removal keeps it. */
  blurred(target: Header): void {
    if (target === this.header && target.isConnected) this.header = null;
  }

  /** Whether the focused header left the page and focus fell to the page's body; it forgets it then. */
  gone(active: unknown, body: unknown): boolean {
    if (!this.header || this.header.isConnected || (active && active !== body)) return false;
    this.header = null;
    return true;
  }
}

export function useHeaderFocus() {
  const held = useRef(new HeaderFocus());
  return {
    onFocus: (event: FocusEvent<HTMLElement>) => held.current.focused(event.target),
    onBlur: (event: FocusEvent<HTMLElement>) => held.current.blurred(event.target),
    gone: (active: Element | null) => held.current.gone(active, document.body),
  };
}
