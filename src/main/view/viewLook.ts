import type { JoinedHome, OwnLook } from "@core/devices/joinedHome";
import {
  presetKeymap,
  readSavedKeymap,
  type SavedKeymap,
  type SavedKeymapRead,
} from "@shared/keymap";
import { NEW_PROFILE_PRESET } from "@shared/keyPresets";
import {
  type Appearance,
  DEFAULT_APPEARANCE,
  DEFAULT_LAYOUT,
  foldAmbientPause,
  type Layout,
  type PersonalPanels,
  type ShellPreferences,
} from "@shared/preferences";
import type { PreferenceSource } from "../windowSize";

/** No word yet from the first mate on its panels switch: none are drawn. */
const PANELS_UNHEARD: PersonalPanels = { enabled: false, offReason: null };

function withoutCopyOnSelect(appearance: Appearance): Appearance {
  const { copyOnSelect: _, ...rest } = appearance;
  return rest;
}

/**
 * An appearance change as the first mate beside a window is sent it: one from
 * before Copy on select reads the look strictly, so it is sent no such field.
 */
export function appearanceForHome(
  asked: Record<string, unknown>,
  homeKeeps: boolean,
): Record<string, unknown> {
  if (homeKeeps) return asked;
  const { copyOnSelect: _, ...rest } = asked;
  return rest;
}

/**
 * The look the window keeps after the first mate answered a change: from a
 * first mate that cannot keep Copy on select, the window's own choice is put
 * back on its answer, the asked one when the change names it.
 */
export function withOwnChoice(
  answered: Appearance,
  asked: Record<string, unknown>,
  homeKeeps: boolean,
  current: boolean,
): Appearance {
  if (homeKeeps) return answered;
  const chosen = typeof asked.copyOnSelect === "boolean" ? asked.copyOnSelect : current;
  return chosen ? { ...answered, copyOnSelect: true } : answered;
}

/**
 * This Mac's own look while it controls Firstmate on another Mac
 * (captain's pick on FI3-681, docs/view.md): size, theme, wash, crew model
 * names and how the panels sit are set here, starting from the other Mac's
 * when it joins, and the other Mac keeps its own. Whether the captain's
 * panels run at all is the first mate's switch, heard from it and never
 * kept here (docs/view.md, "Panels in every window"). The keys a person changes here
 * are this Mac's too (docs/keyboard.md): they start on a new profile's
 * preset, and the other Mac never hears of them. A look kept from a version
 * before presets, which saved no keys, stays on Legacy.
 */
export class ViewLook implements PreferenceSource {
  private look: OwnLook | null;
  /**
   * Copy on select as this computer's person last set it, kept in a record
   * of its own beside the look (`JoinedHome.setCopyOnSelect`). It is never
   * taken from the other Mac and never saved in the look, whose strict shape
   * an older build rejects whole.
   */
  private copyOnSelect: boolean;
  /**
   * Set while the choice was made beside a first mate that could not keep it:
   * the window holds it against the home's own value until the home can take
   * it (`handOver`), so a first mate updated later neither loses nor revives it.
   */
  private unsent = false;
  /** The first mate's panels switch as last heard; off until it is. */
  private panels: PersonalPanels = PANELS_UNHEARD;
  private readonly listeners = new Set<(value: ShellPreferences) => void>();

  /**
   * `followsHome` says whether Copy on select is this computer's own and
   * kept by the first mate beside this window, so the window follows it; a
   * window controlling another computer's first mate, or beside one from
   * before the setting, keeps its own in a record of its own that outlasts
   * a restart.
   */
  constructor(
    private readonly store: JoinedHome,
    private readonly emit: (value: ShellPreferences) => void,
    private readonly home?: () => boolean,
  ) {
    this.look = store.look();
    this.copyOnSelect = store.copyOnSelect();
    this.unsent = home !== undefined && store.copyOnSelectUnsent();
  }

  private followsHome(): boolean {
    return this.home?.() ?? false;
  }

  /** Whether this Mac has a look of its own yet; until then it takes the other Mac's once. */
  seeded(): boolean {
    return this.look !== null;
  }

  /** Starts from the other Mac's look, once, with this Mac's keys on a new profile's preset. */
  seed(from: OwnLook): void {
    if (this.look) return;
    if (this.followsHome()) this.copyOnSelect = from.appearance.copyOnSelect === true;
    this.save({
      ...from,
      appearance: withoutCopyOnSelect(from.appearance),
      keyboard: from.keyboard ?? presetKeymap(NEW_PROFILE_PRESET),
    });
  }

  get(): ShellPreferences {
    return {
      // A look kept or followed from before the pause retired reads off (docs/ambient-music.md).
      appearance: {
        ...foldAmbientPause(this.look?.appearance ?? DEFAULT_APPEARANCE),
        ...(this.copyOnSelect ? { copyOnSelect: true } : {}),
      },
      layout: this.look?.layout ?? DEFAULT_LAYOUT,
      panels: this.panels,
    };
  }

  /**
   * The first mate's panels switch, which is the first mate's alone
   * (docs/view.md, "Panels in every window"): heard at each welcome and
   * whenever it changes there, never kept, and off until it is heard.
   */
  heardPanels(panels: PersonalPanels | null): void {
    const next = panels ?? PANELS_UNHEARD;
    if (next.enabled === this.panels.enabled && next.offReason === this.panels.offReason) return;
    this.panels = next;
    this.tell();
  }

  /**
   * Takes the first mate's look whole, and its keys when given: the window
   * opened beside a first mate a command started follows that first mate's
   * look and keys, on its computer only (docs/run.md, "The window opened
   * beside it"). The copy kept here is what the window draws with before
   * that first mate answers and while it is down.
   */
  follow(theirs: ShellPreferences, keys?: SavedKeymap): void {
    this.panels = theirs.panels;
    if (this.followsHome() && !this.unsent) {
      this.copyOnSelect = theirs.appearance.copyOnSelect === true;
      // The record always holds the latest choice, so a restart before the welcome starts from it.
      this.keepCopyOnSelect();
    }
    const keyboard = keys ?? this.look?.keyboard;
    this.save({
      appearance: withoutCopyOnSelect(theirs.appearance),
      layout: theirs.layout,
      ...(keyboard === undefined ? {} : { keyboard }),
    });
  }

  subscribe(listener: (value: ShellPreferences) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * The controlling window's own save, kept only here: a failed write
   * throws and leaves the saved look in place, so Settings says why and
   * shows the saved look again. The Copy on select switch is this Mac's own
   * record, not part of the look.
   */
  setAppearance(appearance: Appearance): Appearance {
    const { stored, shown } = this.takeChoice(appearance, true);
    this.keep({ ...this.own(), appearance: stored });
    return shown;
  }

  setLayout(layout: Layout): Layout {
    this.keep({ ...this.own(), layout });
    return layout;
  }

  /**
   * The beside window's copy of a look its first mate just kept, which a failed write leaves in place.
   * `named` says the change names the switch itself. A change that does not,
   * made while a choice waits for its first mate, takes nothing of the
   * switch from the answer: the first mate's own value is not the choice.
   */
  followAppearance(appearance: Appearance, named = true): Appearance {
    const { stored, shown } = this.takeChoice(appearance, named);
    this.save({ ...this.own(), appearance: stored });
    return shown;
  }

  private takeChoice(
    appearance: Appearance,
    named: boolean,
  ): { stored: Appearance; shown: Appearance } {
    const folded = foldAmbientPause(appearance);
    const waiting = this.unsent && this.followsHome() && !named;
    // An omitted switch is no change, as at the core; only an explicit value sets it.
    const next =
      waiting || typeof folded.copyOnSelect !== "boolean" ? this.copyOnSelect : folded.copyOnSelect;
    // Only a window beside a first mate that cannot keep it has one to give it to later, and only a
    // change of the switch itself is waiting: another setting saved there never marks it.
    let unsent = this.unsent;
    if (this.home === undefined || (this.followsHome() && !waiting)) unsent = false;
    else if (!waiting && next !== this.copyOnSelect) unsent = true;
    // Kept before it is said: a record that cannot be written refuses the change, so neither this
    // window nor its first mate reports a choice that a restart would take back.
    if (next !== this.copyOnSelect || unsent !== this.unsent)
      this.store.setCopyOnSelect(next, unsent);
    this.unsent = unsent;
    this.copyOnSelect = next;
    return {
      stored: withoutCopyOnSelect(folded),
      shown: next ? { ...folded, copyOnSelect: true } : withoutCopyOnSelect(folded),
    };
  }

  /** The choice a first mate that could not keep it now can, to be given it once; null when none waits. */
  handOver(): boolean | null {
    return this.unsent && this.followsHome() ? this.copyOnSelect : null;
  }

  /**
   * The first mate answered the pending choice handed to it: only that exact
   * choice, still the window's own, is settled. A different answer, or a
   * choice made since, stays waiting.
   */
  acknowledge(handed: boolean, answered: Appearance): void {
    if (!this.unsent || this.copyOnSelect !== handed || (answered.copyOnSelect === true) !== handed)
      return;
    this.unsent = false;
    this.keepCopyOnSelect();
  }

  private keepCopyOnSelect(): void {
    try {
      this.store.setCopyOnSelect(this.copyOnSelect, this.unsent);
    } catch {
      // Kept for this run; the next one starts off.
    }
  }

  followLayout(layout: Layout): Layout {
    this.save({ ...this.own(), layout });
    return layout;
  }

  /** The keys a person changed on this Mac while it controls another. */
  keymap(): SavedKeymapRead {
    // A look saved before presets kept no keys: Legacy, as every key was then.
    return readSavedKeymap(this.look?.keyboard, this.look ? "legacy" : NEW_PROFILE_PRESET);
  }

  /**
   * Kept with the look, but not pushed as it: the keys are not part of what
   * the window's look shows, and the window's installed map reads them
   * again itself after its own write (./keyboard.ts).
   */
  setKeymap(keymap: SavedKeymap): void {
    const look: OwnLook = { ...this.own(), keyboard: keymap };
    this.store.setLook(look);
    this.look = look;
  }

  private own(): OwnLook {
    const { appearance, layout } = this.get();
    const kept = withoutCopyOnSelect(appearance);
    return this.look?.keyboard === undefined
      ? { appearance: kept, layout }
      : { appearance: kept, layout, keyboard: this.look.keyboard };
  }

  private keep(look: OwnLook): void {
    this.store.setLook(look);
    this.look = look;
    this.tell();
  }

  private save(look: OwnLook): void {
    this.look = look;
    try {
      this.store.setLook(look);
    } catch {
      // Kept for this run; the next one starts from the other Mac's again.
    }
    this.tell();
  }

  private tell(): void {
    const value = this.get();
    this.emit(value);
    for (const listener of this.listeners) listener(value);
  }
}
