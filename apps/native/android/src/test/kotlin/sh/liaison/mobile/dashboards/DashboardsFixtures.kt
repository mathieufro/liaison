// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.dashboards

import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.GetDashboardBlockDataData
import sh.liaison.core.contract.GetDashboardData
import sh.liaison.core.dashboards.DashboardsClient
import sh.liaison.core.dashboards.TableInfo
import sh.liaison.core.dashboards.TableRow
import sh.liaison.core.log.NoopLogger
import sh.liaison.core.platform.ClientInfo
import sh.liaison.core.platform.ClientPlatform
import sh.liaison.core.platform.InMemorySecureStore
import sh.liaison.core.server.ServerConnection
import sh.liaison.mobile.FakeLiaison
import sh.liaison.mobile.SERVER

/**
 * Server-shaped dashboard answers (the contract's dashboardViewSchema, blockDataSchema, table
 * info and rows), the same as the core's DashboardFixtures.
 */
object Dx {
    const val DASHBOARD_ID = "11111111-1111-4111-8111-111111111111"
    const val TABLE_ID = "22222222-2222-4222-8222-222222222222"

    val SPEC: String = """{"v":1,"timeRange":{"preset":"last30d"},"compare":"lastYear",
        "filters":[{"id":"region","label":"Region","type":"select"},{"id":"tags","label":"Tags","type":"multi"}],
        "blocks":[
          {"id":"rev","type":"metric","title":"Revenue","map":{"value":"total","format":"currency","currency":"EUR","target":20000}},
          {"id":"orders","type":"bar","title":"Orders by day","map":{"x":"day","y":"count"}},
          {"id":"pipe","type":"bar","title":"Pipeline","map":{"x":"stage","y":"count"}},
          {"id":"funnel","type":"funnel","title":"Signup funnel","map":{"stages":[]}},
          {"id":"top","type":"table","title":"Top customers","map":{"columns":[{"field":"name","label":"Name"},{"field":"total","label":"Total","format":"number"}]}},
          {"id":"stock","type":"table","title":"Stock","source":{"kind":"table","table":"$TABLE_ID"},"map":{"editable":true,"staleAfterDays":30}},
          {"id":"note","type":"text","title":"Notes","text":"**Read me**"},
          {"id":"spend","type":"line","title":"Spend","timeRange":"fixed","map":{"x":"day","y":"amount"}}
        ]}"""

    val DASHBOARD: String = """{"data":{"id":"$DASHBOARD_ID","title":"Sales","visibility":"org","orgAccess":"viewer","shared":true,
        "ownerUserId":"u2","spec":$SPEC,"version":7,"createdBy":"u2","updatedBy":"u2","createdAt":"2026-10-01T09:00:00Z",
        "updatedAt":"2026-11-30T09:00:00Z","canEdit":true,"canShare":true,"canDelete":false,
        "range":{"timeRange":{"preset":"last7d"},"compare":"previousPeriod","saved":true,"window":{"from":"2026-11-24","to":"2026-11-30"},
                 "compareWindow":{"from":"2026-11-17","to":"2026-11-23"}},
        "defaultRange":{"timeRange":{"preset":"last30d"},"compare":"lastYear"},
        "blockTimeRange":{"spend":"fixed"},"usesTimeRange":true,
        "filters":{"values":{"region":["EU"]},"saved":true},"defaultFilters":{"region":[]},
        "today":"2026-11-30","timeZone":"Europe/Paris"}}"""

    val METRIC: String = """{"blockId":"rev","kind":"metric","value":15000,"previous":12000,"target":20000,
        "meta":{"sourceRows":40,"truncated":false,"skippedRows":2,"format":"currency","currency":"EUR"},
        "cached":false,"computedAt":"2026-11-30T09:58:00Z","window":{"mode":"dashboard","preset":"last7d","from":"2026-11-24","to":"2026-11-30"},
        "compareWindow":{"mode":"previousPeriod","from":"2026-11-17","to":"2026-11-23"}}"""

    val BARS: String = """{"blockId":"orders","kind":"bar","labels":["2026-11-28","2026-11-29","2026-11-30"],
        "series":[{"name":"Web","values":[3,5,2]},{"name":"Shop","values":[1,null,4]}],
        "previous":{"labels":["2026-11-21","2026-11-22","2026-11-23"],"series":[{"name":"Web","values":[2,2,2]},{"name":"Shop","values":[null,null,null]}]},
        "display":{"stacked":true},"inProgressLabel":"2026-11-30",
        "headline":[{"key":"total","label":"Orders","value":15,"previous":6}],
        "meta":{"sourceRows":15,"truncated":true,"skippedRows":0},"computedAt":"2026-11-30T09:58:00Z",
        "window":{"mode":"dashboard","preset":"last7d","from":"2026-11-24","to":"2026-11-30"}}"""

    val PIPELINE: String = """{"blockId":"pipe","kind":"bar","labels":["Lead","Won"],"series":[{"name":"count","values":[4,1]}],
        "display":{"stackedSingle":true},"paint":{"labels":["#ff0000",null]},
        "meta":{"sourceRows":5,"truncated":false,"skippedRows":0}}"""

    val FUNNEL: String = """{"blockId":"funnel","kind":"funnel","labels":["Visit","Signup","Paid"],"series":[{"name":"n","values":[200,50,0]}],
        "meta":{"sourceRows":3,"truncated":false,"skippedRows":0}}"""

    val TABLE: String = """{"blockId":"top","kind":"table","columns":[{"field":"name","label":"Name"},{"field":"total","label":"Total","format":"number"}],
        "rows":[{"name":"Acme","total":1200.5},{"name":"Globex","total":800}],
        "links":[{"kind":"entity","app":"kernel","entityType":"company","id":"c1"},null],
        "meta":{"sourceRows":2,"truncated":false,"skippedRows":0}}"""

    val TEXT: String = """{"blockId":"note","kind":"text","markdown":"**Read me**"}"""

    val NO_ACCESS: String = """{"blockId":"spend","error":"no_access","message":"You don't have access."}"""

    val OWN_PERIOD: String = """{"blockId":"spend","kind":"line","labels":["2026-11-01"],"series":[{"name":"amount","values":[10]}],
        "meta":{"sourceRows":1,"truncated":false,"skippedRows":0},
        "window":{"mode":"fixed","dates":[{"token":"start","date":"2026-11-01"},{"token":"end","date":"2026-11-30T00:00:00Z"}]}}"""

    val TABLE_INFO: String = """{"id":"$TABLE_ID","name":"Stock","columns":[
          {"key":"item","label":"Item","type":"text","required":true},
          {"key":"qty","label":"Quantity","type":"number"},
          {"key":"price","label":"Price","type":"amount","currency":"EUR"},
          {"key":"due","label":"Due","type":"date"},
          {"key":"state","label":"State","type":"choice","choices":["Open","Done"]},
          {"key":"tags","label":"Tags","type":"choices","choices":["a","b"]},
          {"key":"ok","label":"Checked","type":"checkbox"},
          {"key":"who","label":"Owner","type":"person"},
          {"key":"total","label":"Total","type":"formula","formula":{"expr":"qty * price"}},
          {"key":"live","label":"Live","type":"lookup","lookup":{"source":{"tool":"shop_stock"},"match":{"field":"sku","on":"item"},"value":"stock","valueType":"number"}}
        ],"droppedKeys":[],"agentWritesNeedApproval":true,"orgAccess":"viewer","myRole":"editor","rowCount":2,"version":4,"updatedAt":"2026-11-30T09:00:00Z"}"""

    fun row(id: String, version: Int, item: String, qty: Int, by: String = "Ann"): String =
        """{"id":"$id","cells":{"item":"$item","qty":$qty,"price":2.5,"due":"2026-12-03","state":"Open","tags":["a"],"ok":true,"who":"u1","total":${qty * 2.5},"live":7},
            "version":$version,"updatedAt":"2026-11-30T08:00:00Z","updatedBy":{"type":"user","id":"u1","label":"$by"}}"""

    fun dashboard(): GetDashboardData = ContractJson.decodeFromString(
        sh.liaison.core.contract.Envelope.serializer(GetDashboardData.serializer()),
        DASHBOARD,
    ).data

    fun data(json: String): GetDashboardBlockDataData = ContractJson.decodeFromString(GetDashboardBlockDataData.serializer(), json)

    fun table(): TableInfo = ContractJson.decodeFromString(TableInfo.serializer(), TABLE_INFO)

    fun tableRow(id: String, version: Int, item: String, qty: Int): TableRow = ContractJson.decodeFromString(TableRow.serializer(), row(id, version, item, qty))
}


/** A fake server, a scope and the dashboards deps over them. */
class DashWorld {
    val server = FakeLiaison()
    private val thread = Executors.newSingleThreadExecutor().asCoroutineDispatcher()
    val scope = CoroutineScope(SupervisorJob() + thread)
    val connection = ServerConnection(SERVER, ClientInfo(ClientPlatform.ANDROID, "2.0.0"), InMemorySecureStore(), NoopLogger, server.engine, cacheDispatcher = Dispatchers.Unconfined)
    val deps = DashboardsDeps(DashboardsClient(connection.api), cacheOf = { null }, selfId = { "u1" })
    @Volatile var offline = false
    val notices = java.util.Collections.synchronizedList(mutableListOf<DashNotice>())

    init {
        runBlocking { connection.auth.saveSession("A0", "R0") }
    }

    fun close() = scope.cancel()
}
