import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from "react";

type Same = (draft: string, saved: string) => boolean;
const exactly: Same = (draft, saved) => draft === saved;

/**
 * The draft after the saved value changed from `before` to `saved`: it follows only while it still
 * says what the old saved value was, as the field submits it (a trimmed or numeric value), so text
 * typed since survives.
 */
export function draftAfterSaved(
  current: string,
  before: string,
  saved: string,
  same: Same = exactly,
): string {
  return same(current, before) ? saved : current;
}

/**
 * A field's draft beside the value saved for it. A change of the saved value (a save answered, a
 * refused one discarded) moves the draft only while the person has not changed what that save sent.
 */
export function useSavedDraft(
  saved: string,
  same: Same = exactly,
): [string, Dispatch<SetStateAction<string>>] {
  const [draft, setDraft] = useState(saved);
  const was = useRef(saved);
  const sameRef = useRef(same);
  sameRef.current = same;
  useEffect(() => {
    const before = was.current;
    was.current = saved;
    if (before !== saved) {
      setDraft((current) => draftAfterSaved(current, before, saved, sameRef.current));
    }
  }, [saved]);
  return [draft, setDraft];
}
