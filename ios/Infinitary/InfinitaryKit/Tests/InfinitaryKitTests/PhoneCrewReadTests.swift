import Foundation
import Testing
@testable import InfinitaryKit

/// The captain's choice on the long Crewmate tab: its read each second carries lines only when the transcript changed.
/// The record names the revision it draws, and the home answers that it still stands with no lines
/// (`crewmate-transcript-held`); the shapes are the published contract's answers to `inf:tasks:crewmate`.
struct PhoneCrewReadTests {
    private func read(_ json: [String: Any]) throws -> PhoneCrewRead {
        try JSONDecoder().decode(PhoneCrewRead.self, from: JSONSerialization.data(withJSONObject: json))
    }

    @Test func anUnmovedTranscriptReadsAsStillStanding() throws {
        let answer = try read(["taskId": "t-buoys", "revision": "s1.jsonl:4|s0:0|r0|i0|open", "unchanged": true])
        guard case .unchanged = answer else { Issue.record("an unchanged answer decoded as a transcript"); return }
    }

    @Test func aMovedTranscriptReadsWholeWithItsRevision() throws {
        let answer = try read([
            "taskId": "t-buoys", "earlier": 0, "revision": "s1.jsonl:5|s0:0|r0|i0|open",
            "lines": [["id": "brief", "kind": "brief", "at": 1, "text": "Count the buoys."]],
        ])
        guard case .crew(let crew) = answer else { Issue.record("a transcript decoded as unchanged"); return }
        #expect(crew.revision == "s1.jsonl:5|s0:0|r0|i0|open")
        #expect(crew.lines.map(\.words) == ["Count the buoys."])
    }

    /// The review of the held read: a steer lost to a dropped connection, which the home never took, is taken back on
    /// the first read after reconnecting (docs/ios.md), even when that read answers that the transcript did not move.
    @Test func aLostSteerIsTakenBackOnAnUnchangedAnswer() throws {
        let held = try #require(try read([
            "taskId": "t-buoys", "earlier": 0, "revision": "s1.jsonl:5|s0:0|r0|i0|open",
            "lines": [["id": "brief", "kind": "brief", "at": 1, "text": "Count the buoys."]],
        ]).standing(holding: nil))
        var ledger = PhoneIntentLedger()
        ledger.add(.steer(task: "t-buoys", text: "Count the ones by the breakwater first.", before: PhoneIntentLedger.captainSteers(held)))
        ledger.lose(ledger.intents[0].id, welcome: 1)
        let unchanged = try read(["taskId": "t-buoys", "revision": "s1.jsonl:5|s0:0|r0|i0|open", "unchanged": true])
        let standing = try #require(unchanged.standing(holding: held))
        #expect(ledger.saw(.crew(standing), welcome: 2).count == 1)
        #expect(ledger.isEmpty)
    }
}
