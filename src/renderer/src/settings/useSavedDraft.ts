import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from "react";

/**
 * A field's draft beside the value saved for it. A change of the saved value (a save answered, a
 * refused one discarded) moves the draft only while the person has not typed over the old one, so
 * text typed after a refusal survives the discard.
 */
export function useSavedDraft(saved: string): [string, Dispatch<SetStateAction<string>>] {
  const [draft, setDraft] = useState(saved);
  const was = useRef(saved);
  useEffect(() => {
    const before = was.current;
    was.current = saved;
    if (before !== saved) setDraft((current) => (current === before ? saved : current));
  }, [saved]);
  return [draft, setDraft];
}
