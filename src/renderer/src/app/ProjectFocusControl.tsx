import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { elsewhereWords, type ProjectPill } from "@shared/projectFocus";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, IconButton } from "../design";
import { PointMenu } from "../design/core/PointMenu";
import { useRestLabel } from "../design/core/restLabel";
import { motionToken } from "../design/motion";
import { type CommandKeys, useCommandKeys } from "./keyHints";
import { idleMark, waitingMark, workingMark } from "./projectMarks";
import "./projectFocus.css";
import { moveRefusal, projectFocus, useProjectFocus } from "./projectFocus";

/**
 * The top bar's project pill (docs/project-focus.md; the design skill's
 * components/core/ProjectFocus.prompt.md). At rest one pill sits centred in
 * the bar: All projects, or the focused project's name, with the Tasks
 * panel's waiting, working and idle marks and a right-pointing arrow, because the
 * projects open to the right of All projects. Pressing it opens the row,
 * centred on the bar: All projects, then one pill per project, each gliding
 * out from where the pill was so the row fans out both ways, and at its end
 * the same arrow turned back, which folds the row again. Esc, a
 * press outside the row and a pick fold it too.
 *
 * Focused, the pill wears the accent border and a × beside it (Show all
 * projects), and a quiet tail says how many tasks wait on the captain in
 * other projects, which opens the row. A row too wide for the bar's room
 * ends in a +N pill that lists the rest.
 *
 * A project the person moved to Inactive has no pill of its own: the row
 * ends in Inactive (n), folded, whose list focuses one or restores it. A
 * right-click on a project's pill, or I on it, moves it there. The row stays
 * open through both and is measured again with nothing replayed.
 */

/** The bar's room the row may take, in the bar's own coordinates. */
export type BarRoom = { left: number; right: number };

/** Space between pills, px: the row's `gap`. */
const GAP_PX = 6;
/** The gap left clear at the room's edges, px. */
const EDGE_PX = 12;
/** Each further pill starts its glide this much later, ms, up to the last. */
const STAGGER_MS = 24;
const STAGGER_LAST_MS = 120;

type Phase = "closed" | "measuring" | "open" | "closing";

/** The one list open under the row. */
type OpenList = "more" | "inactive" | null;

/** Where the open row sits, and where each pill glides from. */
type Placement = {
  left: number;
  /** The projects drawn in the row; the rest are behind the +N pill. */
  shown: readonly string[];
  /** Each drawn item's start, px from its place: "all", project ids, "more", "inactive", "fold". */
  from: Readonly<Record<string, number>>;
};

function arrow(back: boolean) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={back ? "m15 18-6-6 6-6" : "m9 18 6-6-6-6"} />
    </svg>
  );
}

type CountsOf = { waiting: number; working: number; idle: number };

function Counts({ waiting, working, idle }: CountsOf) {
  return (
    <>
      {waiting > 0 && (
        <span className="fm-pf-n" data-pf-count="waiting">
          {waitingMark}
          {waiting}
        </span>
      )}
      {working > 0 && (
        <span className="fm-pf-n" data-pf-count="working">
          {workingMark}
          {working}
        </span>
      )}
      {idle > 0 && (
        <span className="fm-pf-n" data-pf-count="idle">
          {idleMark}
          {idle}
        </span>
      )}
    </>
  );
}

/** The words a pill's rest shows: its name and its three counts. */
function wordsOf(name: string, { waiting, working, idle }: CountsOf): string {
  return m.shellProjectPillWords({
    name,
    waiting: formatNumber(waiting),
    working: formatNumber(working),
    idle: formatNumber(idle),
  });
}

type Item = CountsOf & { id: string; name: string; key?: string };

/** Asked for by a right-click, the menu key or Shift+F10 on a project: what can be done with it. */
type AskMenu = (project: { id: string; name: string }, at: { x: number; y: number }) => void;

/** The keys a project's pill or list item takes beside the row's own: I moves it, the menu key asks. */
function projectKeys(
  project: { id: string; name: string },
  { onMove, onMenu }: { onMove: (id: string) => void; onMenu: AskMenu },
) {
  return {
    "aria-keyshortcuts": MOVE_KEY,
    onContextMenu: (event: React.MouseEvent<HTMLElement>) => {
      event.preventDefault();
      onMenu(project, { x: event.clientX, y: event.clientY });
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
      if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
        event.preventDefault();
        const box = event.currentTarget.getBoundingClientRect();
        onMenu(project, { x: box.left + box.width / 2, y: box.top + box.height / 2 });
        return;
      }
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.repeat) return;
      if (event.key.toLowerCase() !== MOVE_KEY.toLowerCase()) return;
      event.preventDefault();
      onMove(project.id);
    },
  };
}

/** Moves the project under focus to Inactive, while its pill or list item holds focus. */
const MOVE_KEY = "I";

function OptionPill({
  item,
  checked,
  stop,
  keep,
  slide,
  onPick,
  onMove,
  onMenu,
  setRef,
}: {
  item: Item;
  checked: boolean;
  stop: boolean;
  /** The pill a pick or a fold keeps in sight while the others fold into it. */
  keep: boolean;
  slide: React.CSSProperties;
  onPick: (id: string) => void;
  onMove: (id: string) => void;
  onMenu: AskMenu;
  setRef: (id: string, node: HTMLButtonElement | null) => void;
}) {
  const rest = useRestLabel(wordsOf(item.name, item));
  const restRef = rest.ref;
  const ref = useCallback(
    (node: HTMLButtonElement | null) => {
      restRef(node);
      setRef(item.id, node);
    },
    [restRef, setRef, item.id],
  );
  return (
    // biome-ignore lint/a11y/useSemanticElements: a native radio cannot hold the pill's counts it is drawn with
    <button
      {...rest}
      {...(item.key === undefined ? {} : projectKeys(item, { onMove, onMenu }))}
      ref={ref}
      type="button"
      role="radio"
      className="fm-pf-pill fm-pf-slide"
      aria-checked={checked ? "true" : "false"}
      aria-label={wordsOf(item.name, item)}
      tabIndex={stop ? 0 : -1}
      data-project-focus-option={item.key ?? "all"}
      data-pf-id={item.id}
      data-pf-quiet={
        item.id !== "all" && item.waiting + item.working + item.idle === 0 ? "" : undefined
      }
      data-pf-keep={keep ? "" : undefined}
      style={slide}
      onPointerEnter={rest.onPointerEnter}
      // The stage lights the pill once the pointer moves onto it, never on
      // enter: the row opens under the pointer that pressed the folded pill,
      // and the browser reports that pill entered with no movement, which
      // dimmed every crewmate on a still click (INF-1292).
      onPointerMove={() => projectFocus.setRest(item.id)}
      onPointerLeave={(event) => {
        rest.onPointerLeave(event);
        projectFocus.setRest(null);
      }}
      onFocus={(event) => {
        rest.onFocus(event);
        projectFocus.setRest(item.id);
      }}
      onBlur={(event) => {
        rest.onBlur(event);
        projectFocus.setRest(null);
      }}
      onClick={() => onPick(item.id)}
    >
      {item.name}
      <Counts waiting={item.waiting} working={item.working} idle={item.idle} />
    </button>
  );
}

export function ProjectFocusControl({ room }: { room: () => BarRoom | null }) {
  const state = useProjectFocus();
  const { pills, focus, shown, row, rowShown, elsewhere } = state;
  const openKeys = useCommandKeys("project-focus.open");
  const clearKeys = useCommandKeys("project-focus.clear");
  const [phase, setPhase] = useState<Phase>("closed");
  const [placement, setPlacement] = useState<Placement | null>(null);
  const [stop, setStop] = useState<string>("all");
  const [list, setList] = useState<OpenList>(null);
  const [asking, setAsking] = useState<{
    id: string;
    name: string;
    at: { x: number; y: number };
  } | null>(null);
  /** Why the last move did not happen, in the words the computer gave. */
  const [refusal, setRefusal] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLButtonElement>(null);
  const anchor = useRef(0);
  const pillRefs = useRef(new Map<string, HTMLButtonElement>());
  const moreRef = useRef<HTMLButtonElement>(null);
  const inactiveRef = useRef<HTMLButtonElement>(null);
  /** What the row in place was measured for, so a move measures it again. */
  const measuredFor = useRef("");
  /** The row is measured again in place: nothing glides a second time. */
  const still = useRef(false);
  /** A move on its way: once the board shows it, focus goes to the first of `on` still drawn. */
  const landing = useRef<{ id: string; toInactive: boolean; on: readonly string[] } | null>(null);
  /** Focus was in the row as it folded: the pill takes it back. */
  const returnFocus = useRef(false);
  /** The row was opened by a key: focus goes onto its pills. */
  const byKey = useRef(false);
  const setRef = useCallback((id: string, node: HTMLButtonElement | null) => {
    if (node) pillRefs.current.set(id, node);
    else pillRefs.current.delete(id);
  }, []);

  const projects = row.filter((project) => !project.inactive);
  const inactive = row.filter((project) => project.inactive);
  /** The projects a focus can hold on. */
  const focusable = new Set(shown ? pills?.projects.map((project) => project.id) : []);
  const focused = row.find((project) => project.id === focus) ?? null;
  const focusInactive = focused?.inactive === true;
  const rowFor = `${projects.map((project) => project.id).join(" ")}/${inactive.length}`;
  const items: Item[] = [
    {
      id: "all",
      name: m.shellProjectAll(),
      waiting: pills?.waiting ?? 0,
      working: pills?.working ?? 0,
      idle: pills?.idle ?? 0,
    },
    ...projects.map((project) => ({ ...project })),
  ];

  // The store says open or closed (a pick, Esc, a press outside, a
  // command); the row plays its way there.
  useEffect(() => {
    if (state.open && (phase === "closed" || phase === "closing")) {
      const pill = pillRef.current;
      const bar = rootRef.current?.offsetParent;
      if (pill && bar)
        anchor.current = pill.getBoundingClientRect().left - bar.getBoundingClientRect().left;
      setList(null);
      setRefusal(null);
      still.current = false;
      setPhase("measuring");
    } else if (!state.open && (phase === "open" || phase === "measuring")) {
      returnFocus.current = rootRef.current?.contains(document.activeElement) ?? false;
      setList(null);
      setAsking(null);
      setRefusal(null);
      landing.current = null;
      setPhase("closing");
    }
  }, [state.open, phase]);

  // A command opens the row with focus on its pills.
  const asked = useRef(state.openAsk);
  useEffect(() => {
    if (state.openAsk !== asked.current) {
      asked.current = state.openAsk;
      byKey.current = true;
    }
  }, [state.openAsk]);

  // A project moved to Inactive or back while the row is open: the row is
  // measured again before the browser paints, so no pill is seen to jump twice.
  useLayoutEffect(() => {
    if (phase !== "open" || measuredFor.current === rowFor) return;
    still.current = true;
    setPhase("measuring");
  }, [phase, rowFor]);

  // Measured once every pill is in the row: how many fit, where the row
  // sits (centred on the bar), and where each pill glides from - the pill
  // it opened out of.
  useLayoutEffect(() => {
    if (phase !== "measuring") return;
    const bar = rootRef.current?.offsetParent;
    const limits = room();
    if (!bar || !limits) {
      setPhase("open");
      return;
    }
    const width = (id: string) => pillRefs.current.get(id)?.offsetWidth ?? 0;
    measuredFor.current = rowFor;
    const fold = 26;
    const more = 40;
    const group = inactive.length > 0 ? (inactiveRef.current?.offsetWidth ?? 0) + GAP_PX : 0;
    const roomWidth = limits.right - limits.left - 2 * EDGE_PX;
    const total = (ids: readonly string[], withMore: boolean) =>
      width("all") +
      ids.reduce((sum, id) => sum + width(id) + GAP_PX, 0) +
      (withMore ? more + GAP_PX : 0) +
      group +
      fold +
      GAP_PX;
    let shown = projects.map((project) => project.id);
    if (total(shown, false) > roomWidth) {
      while (shown.length > 1 && total(shown, true) > roomWidth) shown = shown.slice(0, -1);
      // The focused project always keeps its pill.
      if (focus !== null && !focusInactive && !shown.includes(focus)) {
        const keep = new Set([...shown.slice(0, -1), focus]);
        shown = projects.map((project) => project.id).filter((id) => keep.has(id));
      }
    }
    const withMore = shown.length < projects.length;
    const rowWidth = total(shown, withMore);
    // Centred on the bar, the same line as the folded pill, held inside the room.
    const centred = (bar as HTMLElement).clientWidth / 2 - rowWidth / 2;
    const left = Math.max(
      limits.left + EDGE_PX,
      Math.min(centred, limits.right - EDGE_PX - rowWidth),
    );
    const from: Record<string, number> = {};
    let x = left;
    for (const id of ["all", ...shown]) {
      from[id] = anchor.current - x;
      x += width(id) + GAP_PX;
    }
    if (withMore) {
      from.more = anchor.current - x;
      x += more + GAP_PX;
    }
    from.inactive = anchor.current - x;
    x += group;
    from.fold = anchor.current - x;
    setPlacement({ left, shown, from });
    // A list whose last project moved is gone, not waiting to open again.
    setList((was) =>
      (was === "more" && !withMore) || (was === "inactive" && inactive.length === 0) ? null : was,
    );
    setStop((was) =>
      still.current && (was === "all" || shown.includes(was))
        ? was
        : focusInactive
          ? "all"
          : (focus ?? "all"),
    );
    setPhase("open");
  });

  useEffect(() => {
    if (phase !== "open" || !byKey.current) return;
    byKey.current = false;
    const target = focusInactive ? inactiveRef.current : pillRefs.current.get(focus ?? "all");
    target?.focus({ preventScroll: true });
  }, [phase, focus, focusInactive]);

  // A moved project's pill, item or Restore takes focus with it as it goes:
  // the next one takes it, once the row stands again.
  useEffect(() => {
    const next = landing.current;
    if (phase !== "open" || !next || measuredFor.current !== rowFor) return;
    const moved = row.find((project) => project.id === next.id);
    if (moved && (moved.inactive === true) !== next.toInactive) return;
    landing.current = null;
    const root = rootRef.current;
    const target = next.on
      .map((selector) => root?.querySelector<HTMLElement>(selector))
      .find((found) => found);
    if (target?.dataset.pfId) setStop(target.dataset.pfId);
    target?.focus({ preventScroll: true });
  });

  // Closing plays back, then the pill is drawn again and takes focus back.
  useEffect(() => {
    if (phase !== "closing") return;
    const duration = rootRef.current ? motionToken(rootRef.current, "--dur-quick") : 0;
    const timer = window.setTimeout(() => {
      setPhase("closed");
      setPlacement(null);
    }, duration);
    return () => window.clearTimeout(timer);
  }, [phase]);
  useEffect(() => {
    if (phase === "closed" && returnFocus.current) {
      returnFocus.current = false;
      pillRef.current?.focus({ preventScroll: true });
    }
  }, [phase]);

  useEffect(() => {
    if (phase !== "open") return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Element;
      // A project's own menu is drawn at the window's end, outside the row, and belongs to it.
      if (target.closest('[role="menu"]') || rootRef.current?.contains(target)) return;
      projectFocus.setOpen(false);
    };
    const resized = () => projectFocus.setOpen(false);
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", resized);
    window.addEventListener("blur", resized);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", resized);
      window.removeEventListener("blur", resized);
    };
  }, [phase]);

  // The pill leaves with its row once there is nothing to choose or restore.
  useEffect(() => {
    if (!rowShown && state.open) projectFocus.setOpen(false);
  }, [rowShown, state.open]);

  const pick = (id: string) => projectFocus.pick(id === "all" ? null : id);
  const onMenu: AskMenu = ({ id, name }, at) => setAsking({ id, name, at });
  /** Move a project to Inactive or back; focus lands on the first of `on` still drawn. */
  const move = (id: string, toInactive: boolean, on: readonly string[]) => {
    setRefusal(null);
    // Its pill may go with no pointer or focus leaving it, which is what lets its light go.
    projectFocus.setRest(null);
    landing.current = { id, toInactive, on };
    window.infinitary.projects.setInactive(id, toInactive).catch((caught: unknown) => {
      landing.current = null;
      setRefusal(moveRefusal(caught));
    });
  };
  /** The neighbours of a moved project's control, the one after it first, then `rest`. */
  const beside = (
    projects: readonly ProjectPill[],
    id: string,
    selector: (id: string) => string,
    rest: readonly string[],
  ): string[] => {
    const at = projects.findIndex((project) => project.id === id);
    return [projects[at + 1], projects[at - 1]]
      .flatMap((project) => (project ? [selector(project.id)] : []))
      .concat(rest);
  };
  const toInactive = (id: string) => {
    const behind = list === "more";
    const among = projects.filter(
      (project) => behind !== (placement?.shown ?? []).includes(project.id),
    );
    move(
      id,
      true,
      beside(among, id, (next) => `[data-pf-id="${next}"]`, [`[data-pf-id="all"]`]),
    );
  };
  const restore = (id: string) =>
    move(
      id,
      false,
      beside(inactive, id, (next) => `[data-project-restore="${next}"]`, [
        `[data-pf-id="${id}"]`,
        `[data-pf-id="all"]`,
      ]),
    );
  // A press from the keyboard (Enter or Space: a click with no pointer
  // detail) puts focus on the row's pills, as the command does.
  const openRow = (event: React.MouseEvent) => {
    if (event.detail === 0) byKey.current = true;
    projectFocus.setOpen(true);
  };

  const onRowKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (list) {
        setList(null);
        (list === "more" ? moreRef : inactiveRef).current?.focus();
      } else projectFocus.setOpen(false);
      return;
    }
    const target = event.target as HTMLElement;
    const order = ["all", ...(placement?.shown ?? [])];
    const at = order.indexOf(target.dataset.pfId ?? "");
    if (at < 0 || event.altKey || event.ctrlKey || event.metaKey) return;
    const to =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? (at + 1) % order.length
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? (at - 1 + order.length) % order.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? order.length - 1
              : -1;
    if (to < 0) return;
    event.preventDefault();
    const id = order[to] ?? "all";
    setStop(id);
    pillRefs.current.get(id)?.focus();
  };

  if (!rowShown && phase === "closed") return null;

  if (phase === "closed") {
    const name = focused ? focused.name : m.shellProjectAll();
    const counts: CountsOf = focused ?? {
      waiting: pills?.waiting ?? 0,
      working: pills?.working ?? 0,
      idle: pills?.idle ?? 0,
    };
    return (
      <div ref={rootRef} data-project-focus="closed">
        <SummaryPill
          ref={pillRef}
          name={name}
          counts={counts}
          focused={focused !== null}
          keys={openKeys}
          onOpen={openRow}
        />
        {focused && (
          <IconButton
            label={m.shellProjectShowAll()}
            size={22}
            {...clearKeys}
            data-project-focus-clear=""
            onClick={() => projectFocus.pick(null)}
          >
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </IconButton>
        )}
        {focused && elsewhere > 0 && (
          <button
            type="button"
            className="fm-pf-tail"
            data-project-focus-elsewhere=""
            onClick={openRow}
          >
            {elsewhereWords(elsewhere)}
          </button>
        )}
      </div>
    );
  }

  const measuring = phase === "measuring" || placement === null;
  const shownIds = measuring ? projects.map((project) => project.id) : placement.shown;
  const hidden = projects.filter((project) => !shownIds.includes(project.id));
  const slide = (id: string, index: number): React.CSSProperties =>
    ({
      "--pf-from": `${placement?.from[id] ?? 0}px`,
      "--pf-delay": `${Math.min(index * STAGGER_MS, STAGGER_LAST_MS)}ms`,
    }) as React.CSSProperties;
  const keep = phase === "closing" ? (focus ?? "all") : null;
  const hiddenWaiting = hidden.reduce((sum, project) => sum + project.waiting, 0);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Esc and the arrows move inside the row
    <div
      ref={rootRef}
      data-project-focus={measuring ? "measuring" : phase}
      data-pf-still={still.current && phase !== "closing" ? "" : undefined}
      style={{ left: placement?.left ?? 0 }}
      onKeyDown={onRowKey}
    >
      <div data-project-focus-row="" role="radiogroup" aria-label={m.shellProjectFocusRow()}>
        {items
          .filter((item) => item.id === "all" || shownIds.includes(item.id))
          .map((item, index) => (
            <OptionPill
              key={item.id}
              item={item}
              checked={(focus ?? "all") === item.id}
              stop={stop === item.id}
              keep={keep === item.id}
              slide={slide(item.id, index)}
              onPick={pick}
              onMove={toInactive}
              onMenu={onMenu}
              setRef={setRef}
            />
          ))}
      </div>
      {hidden.length > 0 && !measuring && (
        <button
          ref={moreRef}
          type="button"
          className="fm-pf-pill fm-pf-slide"
          data-project-focus-more=""
          aria-haspopup="menu"
          aria-expanded={list === "more" ? "true" : "false"}
          aria-label={m.shellProjectMoreCount({ count: hidden.length })}
          style={slide("more", shownIds.length + 1)}
          onClick={() => setList((was) => (was === "more" ? null : "more"))}
          onKeyDown={(event) => {
            if (event.key !== "ArrowDown") return;
            event.preventDefault();
            setList("more");
          }}
        >
          <span className="fm-pf-n" style={{ color: "inherit" }}>{`+${hidden.length}`}</span>
          <Counts waiting={hiddenWaiting} working={0} idle={0} />
        </button>
      )}
      {inactive.length > 0 && (
        <span className="fm-pf-group">
          <button
            ref={inactiveRef}
            type="button"
            className="fm-pf-pill fm-pf-slide"
            data-project-focus-inactive=""
            data-pf-focused={focusInactive ? "" : undefined}
            aria-haspopup="dialog"
            aria-expanded={list === "inactive" ? "true" : "false"}
            style={slide("inactive", shownIds.length + 2)}
            onClick={() => setList((was) => (was === "inactive" ? null : "inactive"))}
            onKeyDown={(event) => {
              if (event.key !== "ArrowDown") return;
              event.preventDefault();
              setList("inactive");
            }}
          >
            {m.shellProjectInactive({ count: formatNumber(inactive.length) })}
            <Counts
              waiting={inactive.reduce((sum, project) => sum + project.waiting, 0)}
              working={0}
              idle={0}
            />
          </button>
          {list === "inactive" && (
            <InactiveList
              projects={inactive}
              focusable={focusable}
              focus={focus}
              onPick={pick}
              onRestore={restore}
            />
          )}
        </span>
      )}
      <span className="fm-pf-slide" style={slide("fold", shownIds.length + 3)}>
        <IconButton
          label={m.shellProjectCloseRow()}
          keys="Esc"
          aria-keyshortcuts="Escape"
          size={26}
          data-project-focus-fold=""
          onClick={() => projectFocus.setOpen(false)}
        >
          {arrow(true)}
        </IconButton>
      </span>
      {list === "more" && hidden.length > 0 && (
        <MoreMenu
          projects={hidden}
          focus={focus}
          at={moreRef.current?.offsetLeft ?? 0}
          onPick={pick}
          onMove={toInactive}
          onMenu={onMenu}
        />
      )}
      {refusal && (
        <div className="fm-pf-menu fm-pf-refusal" role="alert" data-project-focus-refusal="">
          {refusal}
        </div>
      )}
      <PointMenu
        label={asking?.name ?? ""}
        at={asking?.at ?? null}
        items={
          asking
            ? [
                {
                  id: "inactive",
                  label: m.shellProjectMoveInactive(),
                  detail: m.shellProjectMoveInactiveDetail(),
                  keys: MOVE_KEY,
                  keyShortcuts: MOVE_KEY,
                  onSelect: () => toInactive(asking.id),
                },
              ]
            : []
        }
        onClose={() => setAsking(null)}
        zIndex={6}
      />
    </div>
  );
}

function SummaryPill({
  ref,
  name,
  counts,
  focused,
  keys,
  onOpen,
}: {
  ref: React.Ref<HTMLButtonElement>;
  name: string;
  counts: CountsOf;
  focused: boolean;
  keys: CommandKeys;
  onOpen: (event: React.MouseEvent) => void;
}) {
  const words = wordsOf(name, counts);
  const rest = useRestLabel(words, { keys: keys.keys });
  const restRef = rest.ref;
  const setRef = useCallback(
    (node: HTMLButtonElement | null) => {
      restRef(node);
      if (typeof ref === "function") ref(node);
      else if (ref) (ref as React.RefObject<HTMLButtonElement | null>).current = node;
    },
    [ref, restRef],
  );
  return (
    <button
      {...rest}
      ref={setRef}
      type="button"
      className="fm-pf-pill"
      data-project-focus-pill=""
      data-pf-focused={focused ? "" : undefined}
      aria-haspopup="true"
      aria-expanded="false"
      aria-label={m.shellProjectFocusPill({ words })}
      aria-keyshortcuts={keys["aria-keyshortcuts"]}
      data-key-command={keys["data-key-command"]}
      onClick={onOpen}
    >
      {name}
      <Counts {...counts} />
      <span className="fm-pf-arrow">{arrow(false)}</span>
    </button>
  );
}

function MoreMenu({
  projects,
  focus,
  at,
  onPick,
  onMove,
  onMenu,
}: {
  projects: readonly ProjectPill[];
  focus: string | null;
  at: number;
  onPick: (id: string) => void;
  onMove: (id: string) => void;
  onMenu: AskMenu;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("[role=menuitemradio]")?.focus();
  }, []);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the arrows move between its items
    <div
      ref={ref}
      className="fm-pf-menu"
      role="menu"
      aria-label={m.shellProjectMoreMenu()}
      data-project-focus-menu=""
      style={{ left: at }}
      onKeyDown={(event) => {
        const items = [
          ...(ref.current?.querySelectorAll<HTMLElement>("[role=menuitemradio]") ?? []),
        ];
        const at = items.indexOf(document.activeElement as HTMLElement);
        if (at < 0) return;
        const to =
          event.key === "ArrowDown"
            ? (at + 1) % items.length
            : event.key === "ArrowUp"
              ? (at - 1 + items.length) % items.length
              : -1;
        if (to < 0) return;
        event.preventDefault();
        items[to]?.focus();
      }}
    >
      {projects.map((project) => (
        <button
          key={project.id}
          {...projectKeys(project, { onMove, onMenu })}
          type="button"
          role="menuitemradio"
          className="fm-pf-item"
          data-pf-id={project.id}
          aria-checked={focus === project.id ? "true" : "false"}
          data-project-focus-option={project.key}
          onClick={() => onPick(project.id)}
        >
          {project.name}
          <span style={{ display: "inline-flex", gap: 6 }}>
            <Counts waiting={project.waiting} working={project.working} idle={project.idle} />
          </span>
        </button>
      ))}
    </div>
  );
}

/**
 * The inactive projects, one row each: its name focuses the window on it and
 * leaves it inactive, and Restore brings its pill back. A project no focus
 * can hold on, such as the only one, is named in plain words beside its
 * Restore. It is one Tab stop: up and down keep to the names or to the
 * Restores where the next row has one, and left and right cross between them.
 */
function InactiveList({
  projects,
  focusable,
  focus,
  onPick,
  onRestore,
}: {
  projects: readonly ProjectPill[];
  focusable: ReadonlySet<string>;
  focus: string | null;
  onPick: (id: string) => void;
  onRestore: (id: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [rested, setRested] = useState({ id: focus, restore: false });
  // The button focus last rested on, or the first row's once its project has left.
  const held = projects.some((project) => project.id === rested.id)
    ? rested
    : { id: projects[0]?.id ?? "", restore: false };
  const stop = { id: held.id, restore: held.restore || !focusable.has(held.id ?? "") };
  const stopOf = (id: string, restore: boolean) => ({
    tabIndex: stop.id === id && stop.restore === restore ? 0 : -1,
    onFocus: () => setRested({ id, restore }),
  });
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  }, []);
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const at = projects.findIndex((project) => project.id === stop.id);
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step === 0 && event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const buttons =
      ref.current?.children[
        (at + step + projects.length) % projects.length
      ]?.querySelectorAll<HTMLElement>("button");
    const name = step === 0 ? stop.restore : !stop.restore;
    buttons?.[name ? 0 : buttons.length - 1]?.focus();
  };
  return (
    <div
      ref={ref}
      className="fm-pf-menu fm-pf-inactive"
      role="dialog"
      aria-label={m.shellProjectInactiveList()}
      data-project-focus-inactive-list=""
      onKeyDown={onKeyDown}
    >
      {projects.map((project) => (
        <div key={project.id} className="fm-pf-inactive-row">
          {focusable.has(project.id) ? (
            <button
              {...stopOf(project.id, false)}
              type="button"
              className="fm-pf-item"
              aria-current={focus === project.id ? "true" : undefined}
              aria-label={wordsOf(project.name, project)}
              data-project-focus-option={project.key}
              onClick={() => onPick(project.id)}
            >
              {project.name}
              <span style={{ display: "inline-flex", gap: 6 }}>
                <Counts waiting={project.waiting} working={project.working} idle={project.idle} />
              </span>
            </button>
          ) : (
            <span className="fm-pf-item" data-project-inactive-name={project.key}>
              {project.name}
              <span style={{ display: "inline-flex", gap: 6 }}>
                <Counts waiting={project.waiting} working={project.working} idle={project.idle} />
              </span>
            </span>
          )}
          <Button
            {...stopOf(project.id, true)}
            variant="ghost"
            size="sm"
            aria-label={m.shellProjectRestoreNamed({ name: project.name })}
            data-project-restore={project.id}
            onClick={() => onRestore(project.id)}
          >
            {m.shellProjectRestore()}
          </Button>
        </div>
      ))}
    </div>
  );
}
