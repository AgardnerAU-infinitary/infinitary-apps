import * as m from "@shared/i18n/messages.generated";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CardStack } from "./CardStack";

// INF-8231 gap 6, the captain's pick "Change the code: the Mac stops after one pass too", as the
// phone's "N new" goes away once it has shown each new card (docs/ios.md, INF-7399).
describe('the pager\'s "N new" badge', () => {
  const pager = (props: Parameters<typeof CardStack>[0]) =>
    renderToStaticMarkup(<CardStack count={4} index={3} onNew={() => {}} {...props} />);

  it("presses while a new card besides the shown one is left to show", () => {
    const html = pager({ unreadBefore: 3, unreadCurrent: true, newLeft: true });
    expect(html).toContain("data-card-new");
    expect(html).toContain(m.uiCardStackNew({ count: 4 }));
  });

  it("goes away once each new card besides the shown one was shown, keeping the arrow's dot", () => {
    const html = pager({ unreadBefore: 3, unreadCurrent: true, newLeft: false });
    expect(html).not.toContain("data-card-new");
    expect(html).not.toContain(m.uiCardStackNew({ count: 4 }));
    expect(html).toContain('data-unread-dot="before"');
  });

  it("still counts the shown card alone while its sighting is unconfirmed", () => {
    const html = pager({ unreadCurrent: true, newLeft: false });
    expect(html).not.toContain("data-card-new");
    expect(html).toContain(m.uiCardStackNew({ count: 1 }));
  });

  // INA-131: the resting list's badge is a button while a new row is left, then gone, not a count.
  it("is a button in the list while a new row is left, and gone after the last", () => {
    const left = pager({ listing: true, unreadBefore: 1, unreadCurrent: true, newLeft: true });
    expect(left).toContain("data-card-new");
    const spent = pager({ listing: true, unreadBefore: 1, unreadCurrent: true, newLeft: false });
    expect(spent).not.toContain("data-card-new");
    expect(spent).not.toContain(m.uiCardStackNew({ count: 2 }));
    const only = pager({ listing: true, unreadCurrent: true, newLeft: false });
    expect(only).not.toContain(m.uiCardStackNew({ count: 1 }));
  });
});
