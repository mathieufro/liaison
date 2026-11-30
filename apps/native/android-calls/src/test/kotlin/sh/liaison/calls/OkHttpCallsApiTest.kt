// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class OkHttpCallsApiTest {
    private lateinit var server: MockWebServer
    private lateinit var api: OkHttpCallsApi

    private val grant = """{"data":{"call":{"id":"c1","threadId":"t1","status":"active","transcription":true},
        "token":"lk","url":"wss://rtc.example","identity":"u1:phone","serverNowMs":1700000000000,"leaveToken":"x"}}"""

    @Before fun up() {
        server = MockWebServer()
        server.start()
        api = OkHttpCallsApi("http://127.0.0.1:${server.port}", bearer = { "bearer-1" })
    }

    @After fun down() = server.close()

    @Test fun joinPostsTheDeviceAndReadsTheGrant() = runBlocking {
        server.enqueue(MockResponse(body = grant))
        val r = api.join("c1", "phone-1")
        assertEquals(ApiResult.Ok(JoinGrant("c1", "t1", "active", true, "lk", "wss://rtc.example", "u1:phone", 1_700_000_000_000)), r)
        val req = server.takeRequest()
        assertEquals("POST", req.method)
        assertEquals("/api/calls/c1/join", req.target)
        assertEquals("Bearer bearer-1", req.headers["Authorization"])
        assertEquals("phone-1", JSONObject(req.body!!.utf8()).getString("deviceId"))
    }

    @Test fun startCarriesThePeopleRung() = runBlocking {
        server.enqueue(MockResponse(code = 201, body = grant))
        assertTrue(api.start("t1", "phone-1", listOf("u2")) is ApiResult.Ok)
        val req = server.takeRequest()
        assertEquals("/api/threads/t1/calls", req.target)
        assertEquals("u2", JSONObject(req.body!!.utf8()).getJSONArray("ring").getString(0))
    }

    @Test fun errorsKeepTheServersWords() = runBlocking {
        server.enqueue(MockResponse(code = 404, body = """{"error":{"message":"Call not found","code":"call_not_found"}}"""))
        assertEquals(ApiResult.Failure(404, "call_not_found", "Call not found"), api.join("c9", "phone-1"))
    }

    @Test fun theRingPollAndItsMissingRing() = runBlocking {
        server.enqueue(MockResponse(body = """{"data":{"state":"answered","expiresAt":"x","callStatus":"active"}}"""))
        server.enqueue(MockResponse(code = 404, body = """{"error":{"message":"You were not rung for this call","code":"ring_not_found"}}"""))
        assertEquals(ApiResult.Ok(RingPoll("answered", "active")), api.ringState("c1"))
        assertEquals("GET", server.takeRequest().method)
        assertEquals(404, (api.ringState("c1") as ApiResult.Failure).status)
    }

    @Test fun aChunkGoesUpWithItsHeaders() = runBlocking {
        server.enqueue(MockResponse(code = 201, body = """{"data":{"stored":true}}"""))
        val audio = ByteArray(1234) { it.toByte() }
        val r = api.uploadChunk("c1", ChunkHeaders("phone-1", 2, 1_700_000_000_123, 30_000, final = true), audio)
        assertEquals(ApiResult.Ok(Unit), r)
        val req = server.takeRequest()
        assertEquals("/api/calls/c1/chunks", req.target)
        assertEquals("audio/mp4", req.headers["Content-Type"])
        assertEquals("phone-1", req.headers["x-call-device"])
        assertEquals("2", req.headers["x-call-seq"])
        assertEquals("1700000000123", req.headers["x-call-captured-at"])
        assertEquals("30000", req.headers["x-call-duration-ms"])
        assertEquals("1", req.headers["x-call-final"])
        assertEquals(1234L, req.bodySize)
    }

    @Test fun leaveCarriesFinalSeq() = runBlocking {
        server.enqueue(MockResponse(body = """{"data":{"left":true,"callEnded":false}}"""))
        assertEquals(ApiResult.Ok(Unit), api.leave("c1", "phone-1", 4))
        val body = JSONObject(server.takeRequest().body!!.utf8())
        assertEquals(4, body.getInt("finalSeq"))
        assertEquals("phone-1", body.getString("deviceId"))
    }

    @Test fun noConnectionIsStatusZero() = runBlocking {
        server.close()
        assertEquals(0, (api.decline("c1") as ApiResult.Failure).status)
    }

    @Test fun refusesAPlainWsMediaUrlOutsideDevelopment() {
        assertEquals(null, ApiJson.joinGrant(grant.replace("wss://rtc.example", "ws://rtc.example")))
        assertEquals("ws://10.0.2.2:7880", ApiJson.joinGrant(grant.replace("wss://rtc.example", "ws://10.0.2.2:7880"))?.url)
    }
}
