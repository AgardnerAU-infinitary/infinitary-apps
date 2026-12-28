package com.getinfinitary.app

import android.app.Application
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performKeyInput
import androidx.compose.ui.test.pressKey
import androidx.compose.ui.test.requestFocus
import com.getinfinitary.kit.PhoneRequest
import com.getinfinitary.kit.StandInComputer
import com.getinfinitary.kit.get
import com.getinfinitary.kit.list
import com.getinfinitary.kit.text
import com.getinfinitary.kit.whole
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Issue #889 lists the Filter's projects by what is waiting or working, so a board push can reorder them while the sheet
 * is open. The rows are the desktop's recorded order (`PhoneProjectFocus.generated.json`).
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = Application::class, sdk = [35], qualifiers = "w411dp-h891dp-xxhdpi")
class ProjectFilterOrderTest : PhoneScreenFixture() {
    private val recorded by lazy { StandInComputer.recorded("PhoneProjectFocus.generated.json") }

    private val pills by lazy { recorded["pills"]["projects"].list }

    private fun open(board: JsonElement): StandInComputer {
        val computer = StandInComputer(mapOf(PhoneRequest.`board`.raw to board))
        inReach(computer)
        compose.onNodeWithTag("project-filter").performClick()
        return computer
    }

    private fun drawn(pills: List<JsonElement> = this.pills) = pills.map { it["id"].text!! }
        .sortedBy { compose.onNodeWithTag("filter-$it").fetchSemanticsNode().positionInRoot.y }

    @Test fun theSheetListsTheMacsOrder() {
        open(recorded["board"]!!)
        assertEquals(pills.map { it["id"].text }, drawn())
        picture("filter-sheet-order")
    }

    @Test fun theSheetKeepsAnOlderComputersBoardOrder() {
        val older = recorded["older"]!!
        open(older["board"]!!)
        val want = older["pills"]["projects"].list
        assertEquals(want.map { it["id"].text }, drawn(want))
    }

    @Test fun aPushThatReordersTheRowsKeepsTheKeysOnTheirProject() {
        val board = recorded["board"]!!
        val computer = open(board)
        val quiet = pills.filter { listOf("waiting", "working", "idle").all { count -> it[count].whole == 0 } }
        val (held, mover) = quiet.takeLast(2).map { it["id"].text!! }
        val name = quiet[quiet.size - 2]["name"].text!!
        compose.onNodeWithTag("filter-$held").requestFocus()

        // The project below the held one gets work, so it moves above it.
        val running = board["tasks"].list.first { it["activity"].text == "running" }.jsonObject
        val added = JsonObject(running + ("id" to JsonPrimitive("t-moved")) + ("projectId" to JsonPrimitive(mover)))
        val pushed = JsonObject(board.jsonObject + ("seq" to JsonPrimitive(2)) + ("tasks" to JsonArray(board["tasks"].list + added)))
        computer.frame("t" to "push", "seq" to 1, "channel" to "inf:tasks", "payload" to pushed)
        until { computer.answer(); drawn().indexOf(mover) < drawn().indexOf(held) }

        compose.onNodeWithTag("filter-$held").assertIsFocused().performKeyInput { pressKey(Key.Enter) }
        until { showing("focus-row") }
        compose.onNode(hasText(name, substring = true) and hasAnyAncestor(hasTestTag("focus-row")), useUnmergedTree = true)
            .assertTextContains(name, substring = true)
    }
}
