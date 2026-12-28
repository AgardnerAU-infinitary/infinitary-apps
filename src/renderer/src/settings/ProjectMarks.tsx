import * as m from "@shared/i18n/messages.generated";
import {
  DEFAULT_EMOJI_SIDE,
  EMOJI_SIDES,
  type EmojiSide,
  markAfter,
  oneEmoji,
  PROJECT_COLORS,
  type ProjectColor,
  type ProjectMarkChange,
} from "@shared/projectMarks";
import { type ComponentType, type FormEvent, useEffect, useId, useRef, useState } from "react";
import { useMarksSeq, useProjectMark } from "../app/useProjectMark";
import { Button, GroupedPills, Input } from "../design";
import { ProjectColorDot } from "../design/core/ProjectMark";
import { RowTitle } from "./RowTitle";
import { SettingError } from "./settingRows";

/**
 * A project page's Color and Emoji rows (design skill
 * components/projects/ProjectPage; docs/project-marks.md): what the
 * project's task keys show on its cards. Each choice saves as it is made,
 * and the key in the page's heading shows it. The emoji's side shows once
 * there is an emoji. Choosing one opens a form under the row, where Enter
 * saves the one typed and a press on one of a few common ones saves that;
 * Escape puts the form away and goes no further, so the page stays open.
 * The phone layout's project page draws the same rows, with its own row
 * names and `off` while the first mate's computer takes no changes.
 */

type MarkParts = Omit<ProjectMarkChange, "projectId">;

/** One choice, and once the home answered, the sequence of the first board that carries it. */
type SentChange = { parts: MarkParts; seq?: number };

const COLOR_NAMES: Record<ProjectColor, () => string> = {
  red: m.settingsProjectsMarkColorRed,
  orange: m.settingsProjectsMarkColorOrange,
  yellow: m.settingsProjectsMarkColorYellow,
  green: m.settingsProjectsMarkColorGreen,
  teal: m.settingsProjectsMarkColorTeal,
  blue: m.settingsProjectsMarkColorBlue,
  purple: m.settingsProjectsMarkColorPurple,
  pink: m.settingsProjectsMarkColorPink,
};

const SIDE_NAMES: Record<EmojiSide, () => string> = {
  left: m.settingsProjectsMarkSideLeft,
  right: m.settingsProjectsMarkSideRight,
  both: m.settingsProjectsMarkSideBoth,
};

const COMMON_EMOJI = [..."🚀📖🚢🌱🔥🎨🎵🏠🛒🧪🐙🦊😄🍋🌊🔧"];

const ROW_STYLE = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "var(--space-3)",
  padding: "10px 0",
  borderTop: "1px solid var(--line-1)",
  flexWrap: "wrap",
} as const;

const GROUP_STYLE = { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" } as const;

export function ProjectMarks({
  projectId,
  projectKey,
  off = false,
  Title = RowTitle,
}: {
  projectId: string;
  projectKey: string;
  off?: boolean;
  Title?: ComponentType<{ title: string; note: string }>;
}) {
  const saved = useProjectMark(projectId);
  const seq = useMarksSeq();
  // Choices no board read here carries yet, drawn over the saved mark so a pill never springs
  // back: a board built before a change can arrive after its answer. Each holds only the part it
  // changes, so another window's change to the other part shows through.
  const [sent, setSent] = useState<readonly SentChange[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const chooseButton = useRef<HTMLButtonElement>(null);
  const fields = useId();
  const notCarried = (one: SentChange) => one.seq === undefined || one.seq > seq;
  const mark = sent
    .filter(notCarried)
    .reduce((under, { parts }) => markAfter(under, parts), saved ?? {});

  const change = async (parts: MarkParts) => {
    const next: SentChange = { parts };
    setError(null);
    setSent((all) => [...all.filter(notCarried), next]);
    try {
      const { seq: carriedAt } = await window.infinitary.projects.mark({ projectId, ...parts });
      setSent((all) => all.map((one) => (one.parts === parts ? { parts, seq: carriedAt } : one)));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      setSent((all) => all.filter((one) => one.parts !== parts));
    }
  };

  const wasChoosing = useRef(false);
  useEffect(() => {
    if (wasChoosing.current && !choosing) chooseButton.current?.focus();
    wasChoosing.current = choosing;
  }, [choosing]);

  return (
    <div data-project-marks={projectId}>
      <div style={ROW_STYLE} data-project-mark-row="color">
        <Title
          title={m.settingsProjectsMarkColor()}
          note={m.settingsProjectsMarkColorDescription({ key: projectKey })}
        />
        <GroupedPills
          name={m.settingsProjectsMarkColor()}
          htmlName={`${fields}-color`}
          value={mark.color ?? "none"}
          off={off}
          options={[
            { value: "none" as const, label: m.settingsProjectsMarkColorNone() },
            ...PROJECT_COLORS.map((color) => ({
              value: color,
              label: (
                <>
                  <ProjectColorDot color={color} />
                  {COLOR_NAMES[color]()}
                </>
              ),
            })),
          ]}
          onChange={(value) => void change({ color: value === "none" ? null : value })}
        />
      </div>
      <div style={ROW_STYLE} data-project-mark-row="emoji">
        <Title
          title={m.settingsProjectsMarkEmoji()}
          note={m.settingsProjectsMarkEmojiDescription({ key: projectKey })}
        />
        <span style={GROUP_STYLE}>
          {mark.emoji && (
            <>
              <span data-project-emoji-glyph="" style={{ fontSize: "var(--text-md)" }}>
                {mark.emoji}
              </span>
              <GroupedPills
                name={m.settingsProjectsMarkSide()}
                htmlName={`${fields}-side`}
                value={mark.side ?? DEFAULT_EMOJI_SIDE}
                off={off}
                options={EMOJI_SIDES.map((side) => ({ value: side, label: SIDE_NAMES[side]() }))}
                onChange={(side) => void change({ side })}
              />
            </>
          )}
          <Button
            variant="secondary"
            size="sm"
            ref={chooseButton}
            data-project-emoji-choose=""
            disabled={off}
            aria-expanded={choosing}
            onClick={() => setChoosing(!choosing)}
          >
            {mark.emoji ? m.settingsProjectsMarkEmojiChange() : m.settingsProjectsMarkEmojiChoose()}
          </Button>
          {mark.emoji && (
            <Button
              variant="ghost"
              size="sm"
              data-project-emoji-remove=""
              disabled={off}
              onClick={() => {
                void change({ emoji: null });
                setChoosing(false);
                chooseButton.current?.focus();
              }}
            >
              {m.settingsProjectsMarkEmojiRemove()}
            </Button>
          )}
        </span>
        {choosing && !off && (
          <EmojiForm
            onChoose={(emoji) => {
              void change({ emoji });
              setChoosing(false);
            }}
            onCancel={() => setChoosing(false)}
          />
        )}
        <SettingError error={error} surface="project-marks" />
      </div>
    </div>
  );
}

function EmojiForm({
  onChoose,
  onCancel,
}: {
  onChoose: (emoji: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState("");
  const [refused, setRefused] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const emoji = oneEmoji(text);
    setRefused(emoji === null);
    if (emoji) onChoose(emoji);
  };
  return (
    <form
      data-project-emoji-form=""
      style={{ display: "flex", flexDirection: "column", gap: 8, flexBasis: "100%" }}
      onSubmit={submit}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }}
    >
      <span style={GROUP_STYLE}>
        <Input
          autoFocus
          aria-label={m.settingsProjectsMarkEmojiType()}
          placeholder={m.settingsProjectsMarkEmojiType()}
          value={text}
          onChange={(event) => setText(event.target.value)}
          style={{ flex: "1 1 160px", minWidth: 0, maxWidth: 220 }}
        />
        <Button type="submit" variant="secondary" size="sm">
          {m.settingsProjectsMarkEmojiSave()}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          {m.settingsProjectsMarkEmojiCancel()}
        </Button>
      </span>
      <span style={{ ...GROUP_STYLE, gap: 4 }}>
        {COMMON_EMOJI.map((emoji) => (
          <Button
            key={emoji}
            type="button"
            variant="ghost"
            size="sm"
            data-project-emoji-pick={emoji}
            onClick={() => onChoose(emoji)}
          >
            <span data-project-emoji-glyph="">{emoji}</span>
          </Button>
        ))}
      </span>
      <SettingError
        error={refused ? m.settingsProjectsMarkEmojiOne() : null}
        surface="project-emoji"
      />
    </form>
  );
}
