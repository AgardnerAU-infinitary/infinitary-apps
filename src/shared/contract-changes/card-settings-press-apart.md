# A card's Settings button can be pressed without answering the card

The value of `inf:cards:act` may be `{ navigate: true }` for a card action whose open effect only shows Settings at a place (no browser, folder pick, device change, site or Tailscale change).
The core runs the same checks as for a choice, keeps the first mate's forge sign-in continuation, answers the shell effect, and leaves the card up and answerable.
An action that makes a change on arrival refuses the value, and an older home ignores it and answers the card as it did.
