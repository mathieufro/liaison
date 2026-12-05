// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agents

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import com.github.takahirom.roborazzi.captureRoboImage
import kotlinx.serialization.builtins.ListSerializer
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.liaison.core.agents.ActivityPages
import sh.liaison.core.agents.AgentAccess
import sh.liaison.core.agents.AgentKind
import sh.liaison.core.agents.AgentPage
import sh.liaison.core.agents.AgentTab
import sh.liaison.core.agents.ModelOption
import sh.liaison.core.agents.RoutineDraft
import sh.liaison.core.agents.SettingsDraft
import sh.liaison.core.agents.SkillsSnapshot
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.CreateAgentData
import sh.liaison.core.contract.Envelope
import sh.liaison.core.contract.GetAgentActivityDataItem
import sh.liaison.core.contract.GetAgentKnowledgeDataItem
import sh.liaison.core.contract.GetAgentMemoryTreeData
import sh.liaison.core.contract.ListAgentsDataItem
import sh.liaison.core.contract.ListAppSkillsDataItem
import sh.liaison.core.contract.ListRoutineRunsDataItem
import sh.liaison.core.contract.ListRoutinesDataItem
import sh.liaison.core.contract.ListSkillsDataItem
import sh.liaison.mobile.designsystem.KitVariant
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.designsystem.SHOT_TAG
import sh.liaison.mobile.designsystem.assertKitSemantics

/** The clock the goldens read "Next run" and "updated" against (2026-11-30 10:00 UTC). */
private const val NOW = 1_764_496_800_000L

private val NO_SETTINGS = SettingsActions({}, {}, {}, {}, {}, {}, {})
private val NO_PAGE = PageActions(
    {}, {}, {}, {}, {}, {}, { null }, {}, {}, {}, {}, {}, {}, {}, { _, _ -> }, { _, _ -> }, {}, {}, {}, {}, {}, {}, {}, NO_SETTINGS,
)
private val NO_ROUTINE = RoutineActions({}, {}, {}, {}, {}, {}, {}, {}, {})

private inline fun <reified T> list(json: String, s: kotlinx.serialization.KSerializer<T>): List<T> =
    ContractJson.decodeFromString(Envelope.serializer(ListSerializer(s)), json).data

/**
 * The agent screens (directory, the page's tabs for a member and an owner, a paused no-credits
 * routine with no top-up link, the routine detail and form, failures) in light/dark at font
 * scale 1.0 and 2.0, with the kit's semantics contract. Clock and zone pinned. Goldens:
 * src/test/screenshots/p5_agents_*.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class AgentsScreenshotTest(private val variant: KitVariant) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun variants(): List<Array<Any>> = KitVariant.entries.map { arrayOf(it) }
    }

    @get:Rule
    val compose = createComposeRule()

    @Before
    fun setUp() {
        variant.apply()
        java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("UTC"))
        java.util.Locale.setDefault(java.util.Locale.US)
    }

    private fun shot(name: String, mainTag: String, content: @Composable () -> Unit) {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                CompositionLocalProvider(LocalAgentsClock provides { NOW }) {
                    Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize().testTag(SHOT_TAG)) {
                        Box(Modifier.fillMaxSize()) { content() }
                    }
                }
            }
        }
        compose.onNodeWithTag(mainTag).assertIsDisplayed()
        compose.assertKitSemantics()
        compose.onNodeWithTag(SHOT_TAG).captureRoboImage("src/test/screenshots/p5_agents_${name}_${variant.id}.png")
    }

    private val row = list(Ax.AGENTS, ListAgentsDataItem.serializer())
    private val page = AgentPage(row[0], Ax.detail())
    private val member = AgentAccess(AgentKind.ROLE, null, "u1", Ax.MEMBER + "kernel:routines:write" + "kernel:skills:write")
    private val owner = AgentAccess(AgentKind.PERSONAL, "u1", "u1", listOf("kernel"))

    private fun state(tab: AgentTab, access: AgentAccess = member) = AgentPageState(
        page = Loaded(page, loading = false),
        access = access,
        tab = tab,
        skills = Loaded(SkillsSnapshot(list(Ax.SKILLS, ListSkillsDataItem.serializer()), list(Ax.APP_SKILLS, ListAppSkillsDataItem.serializer())), loading = false),
        routines = Loaded(list(Ax.ROUTINES, ListRoutinesDataItem.serializer()), loading = false),
        memory = Loaded(ContractJson.decodeFromString(Envelope.serializer(GetAgentMemoryTreeData.serializer()), Ax.MEMORY).data, loading = false),
        knowledge = Loaded(list(Ax.KNOWLEDGE, GetAgentKnowledgeDataItem.serializer()), loading = false),
        activity = Loaded(ActivityPages().loaded(list(Ax.ACTIVITY, GetAgentActivityDataItem.serializer())), loading = false),
    )

    @Test
    fun directory() = shot("directory", AgentTags.agent(Ax.AGENT_ID)) {
        AgentsDirectoryScreen(DirectoryState(Loaded(row, loading = false), canCreate = true), false, DirectoryActions({}, {}, {}, {}, {}, {}))
    }

    @Test
    fun overview() = shot("overview", AgentTags.PURPOSE) { AgentPageScreen(state(AgentTab.OVERVIEW), false, NO_PAGE) }

    @Test
    fun routines() = shot("routines", AgentTags.routine("r2")) { AgentPageScreen(state(AgentTab.ROUTINES), false, NO_PAGE) }

    @Test
    fun skills() = shot("skills", AgentTags.skill("s1")) { AgentPageScreen(state(AgentTab.SKILLS), false, NO_PAGE) }

    @Test
    fun memory() = shot("memory", AgentTags.memoryFile("project/reply-format.md")) { AgentPageScreen(state(AgentTab.MEMORY), false, NO_PAGE) }

    @Test
    fun activityOffline() = shot("activityOffline", AgentTags.activity(0)) { AgentPageScreen(state(AgentTab.ACTIVITY, owner), true, NO_PAGE) }

    @Test
    fun settings() = shot("settings", AgentTags.SETTINGS_NAME) {
        val s = ContractJson.decodeFromString(Envelope.serializer(CreateAgentData.serializer()), Ax.SETTINGS).data
        val personal = AgentPage(row[1], Ax.detail(Ax.agent(Ax.PERSONAL_ID, "personal", "u1", "Ann Lee's agent", "@ann")))
        AgentPageScreen(state(AgentTab.SETTINGS, owner).copy(page = Loaded(personal, loading = false), settings = Loaded(s, loading = false), draft = SettingsDraft.of(s), models = listOf(ModelOption("fast", "Fast model"))), false, NO_PAGE)
    }

    @Test
    fun pageFailed() = shot("pageFailed", AgentTags.PAGE_FAILED) { AgentPageScreen(AgentPageState(page = Loaded(null, loading = false, problem = AgentProblem.FAILED)), false, NO_PAGE) }

    @Test
    fun routine() = shot("routine", AgentTags.RUN_NOW) {
        val r = Ax.routineItem(Ax.routine("r2", "weekly-report", enabled = false, status = "paused_no_credits", cron = "0 8 * * 1", lastRunStatus = "skipped_no_credits"))
        val runs = list("""{"data":[{"id":"x1","attempt":1,"hasTranscript":true,"messageCount":3,"orgId":"o1","ranAt":"2026-11-29T08:00:00Z","routineId":"r2","status":"skipped_no_credits","triggerLabel":"Scheduled"}]}""", ListRoutineRunsDataItem.serializer())
        RoutineScreen(RoutineState(Loaded(r, loading = false), Loaded(runs, loading = false)), false, canWrite = true, NO_ROUTINE)
    }

    @Test
    fun routineForm() = shot("routineForm", "agents.form.name") {
        RoutineFormScreen(RoutineFormState(RoutineDraft(name = "daily-digest", description = "Daily digest", prompt = "Summarize the open tickets.", timezone = "Europe/Paris", scopes = listOf("tickets:read"))), false, true, {}, {}, {})
    }
}
