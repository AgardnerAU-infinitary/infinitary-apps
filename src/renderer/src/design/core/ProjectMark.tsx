import { DEFAULT_EMOJI_SIDE, type ProjectColor, type ProjectMark } from "@shared/projectMarks";
import type { ReactNode } from "react";

/**
 * A project's emoji beside its key (the design skill's core rule "Task
 * keys", "A project's mark"), on the side its person chose. It stands
 * outside the key's links and a screen reader passes over it, so the key
 * reads as it does unmarked. A key runs left to right in every language, and
 * the emoji's side with it.
 */
export function ProjectEmoji({
  mark,
  children,
}: {
  mark?: ProjectMark | undefined;
  children: ReactNode;
}) {
  if (!mark?.emoji) return <>{children}</>;
  const side = mark.side ?? DEFAULT_EMOJI_SIDE;
  const emoji = (at: "left" | "right") => (
    <span data-project-emoji={at} aria-hidden="true">
      {mark.emoji}
    </span>
  );
  return (
    <span data-project-mark={side} dir="ltr">
      {side !== "right" && emoji("left")}
      {children}
      {side !== "left" && emoji("right")}
    </span>
  );
}

/**
 * What draws a project's color as a small rounded box behind its letters;
 * nothing for one with no color. A link's own rest (`hot`) rings the box:
 * the accent the letters would turn is too faint on a light theme's tint.
 */
export function projectColorBox(
  mark: ProjectMark | undefined,
  hot = false,
): {
  "data-project-color"?: ProjectColor;
  "data-project-color-hot"?: "";
} {
  if (!mark?.color) return {};
  return { "data-project-color": mark.color, ...(hot ? { "data-project-color-hot": "" } : {}) };
}

/** A project's letters as text with its whole mark, such as `CAP` in its page's heading. */
export function ProjectLetters({
  mark,
  children,
}: {
  mark?: ProjectMark | undefined;
  children: string;
}) {
  return (
    <ProjectEmoji mark={mark}>
      <span {...projectColorBox(mark)}>{children}</span>
    </ProjectEmoji>
  );
}

/** One of the colors as a dot, beside its name where a person chooses it. */
export function ProjectColorDot({ color }: { color: ProjectColor }) {
  return <span data-project-color-dot={color} aria-hidden="true" />;
}
