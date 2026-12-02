package dev.conductor.mobile

import dev.conductor.mobile.data.ConductorApiClient
import dev.conductor.mobile.model.ConnectionConfig
import dev.conductor.mobile.model.DEFAULT_TAILNET_PORT
import dev.conductor.mobile.model.MAX_TAILNET_NODES
import dev.conductor.mobile.model.TailnetEndpointLogic
import dev.conductor.mobile.model.TailnetEndpointScheme
import dev.conductor.mobile.model.TailnetHostKind
import dev.conductor.mobile.model.TailnetNode
import dev.conductor.mobile.model.TailnetNodeHealth
import dev.conductor.mobile.model.TailnetNodeHealthState
import dev.conductor.mobile.model.TailnetNodeRegistryLogic
import dev.conductor.mobile.model.TailnetNodeUpsertInput
import dev.conductor.mobile.model.TailnetParseErrorCode
import dev.conductor.mobile.model.TailnetParseResult
import dev.conductor.mobile.model.TailnetPersistedState
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.Executors

class TailnetMultiNodeTest {

    @Test
    fun classifiesTailnetBoundaryHostsAccurately() {
        assertEquals(TailnetHostKind.TAILSCALE_IP, TailnetEndpointLogic.classifyHost("100.64.0.1"))
        assertEquals(TailnetHostKind.TAILSCALE_IP, TailnetEndpointLogic.classifyHost("100.121.247.7"))
        assertEquals(TailnetHostKind.TAILSCALE_IP, TailnetEndpointLogic.classifyHost("100.127.255.254"))
        assertEquals(TailnetHostKind.EXTERNAL, TailnetEndpointLogic.classifyHost("100.63.255.254"))
        assertEquals(TailnetHostKind.EXTERNAL, TailnetEndpointLogic.classifyHost("100.128.0.1"))
        assertEquals(TailnetHostKind.EXTERNAL, TailnetEndpointLogic.classifyHost("8.8.8.8"))

        assertEquals(TailnetHostKind.TAILSCALE_IPV6, TailnetEndpointLogic.classifyHost("fd7a:115c:a1e0::1"))
        assertEquals(TailnetHostKind.TAILSCALE_IPV6, TailnetEndpointLogic.classifyHost("[fd7a:115c:a1e0::42]"))

        assertEquals(TailnetHostKind.MAGICDNS, TailnetEndpointLogic.classifyHost("mac-studio.tail1234.ts.net"))
        assertEquals(TailnetHostKind.MAGICDNS, TailnetEndpointLogic.classifyHost("macbook-pro"))

        assertEquals(TailnetHostKind.LAN, TailnetEndpointLogic.classifyHost("192.168.1.25"))
        assertEquals(TailnetHostKind.LAN, TailnetEndpointLogic.classifyHost("10.0.0.5"))
        assertEquals(TailnetHostKind.LAN, TailnetEndpointLogic.classifyHost("172.16.0.10"))
        assertEquals(TailnetHostKind.LAN, TailnetEndpointLogic.classifyHost("studio.local"))

        assertEquals(TailnetHostKind.LOOPBACK, TailnetEndpointLogic.classifyHost("127.0.0.1"))
        assertEquals(TailnetHostKind.LOOPBACK, TailnetEndpointLogic.classifyHost("localhost"))
        assertEquals(TailnetHostKind.LOOPBACK, TailnetEndpointLogic.classifyHost("::1"))

        assertEquals(TailnetHostKind.EXTERNAL, TailnetEndpointLogic.classifyHost("example.com"))
        assertFalse(TailnetHostKind.EXTERNAL.isWithinTailnetBoundary)
        assertTrue(TailnetHostKind.TAILSCALE_IP.isWithinTailnetBoundary)
        assertTrue(TailnetHostKind.MAGICDNS.isWithinTailnetBoundary)
    }

    @Test
    fun parsesEndpointInputsAndEnforcesTailnetBoundary() {
        val uriResult = TailnetEndpointLogic.parseEndpointInput(
            TailnetNodeUpsertInput(
                connectUri = "conductor://connect?url=http%3A%2F%2F100.100.10.2%3A4789&token=secret-token-abcdef",
            ),
        )
        assertTrue(uriResult is TailnetParseResult.Ok)
        val parsedUri = (uriResult as TailnetParseResult.Ok).value
        assertEquals(TailnetEndpointScheme.HTTP, parsedUri.scheme)
        assertEquals("100.100.10.2", parsedUri.host)
        assertEquals(4789, parsedUri.port)
        assertEquals("secret-token-abcdef", parsedUri.token)
        assertEquals("100.100.10.2", parsedUri.tailscaleIp)

        val httpsMagicDns = TailnetEndpointLogic.parseEndpointInput(
            TailnetNodeUpsertInput(
                host = "https://workstation.tail999.ts.net",
                token = "tok-12345678",
            ),
        )
        assertTrue(httpsMagicDns is TailnetParseResult.Ok)
        val parsedHttps = (httpsMagicDns as TailnetParseResult.Ok).value
        assertEquals(TailnetEndpointScheme.HTTPS, parsedHttps.scheme)
        assertEquals("workstation.tail999.ts.net", parsedHttps.host)
        assertEquals(443, parsedHttps.port)
        assertEquals("workstation", parsedHttps.label)
        assertEquals(
            "https://workstation.tail999.ts.net",
            TailnetEndpointLogic.buildBaseUrl(parsedHttps.scheme, parsedHttps.host, parsedHttps.port),
        )

        val hostPort = TailnetEndpointLogic.parseEndpointInput(
            TailnetNodeUpsertInput(
                host = "100.64.1.9:5123",
                token = "tok-hostport",
            ),
        )
        assertTrue(hostPort is TailnetParseResult.Ok)
        assertEquals(5123, (hostPort as TailnetParseResult.Ok).value.port)

        // Reject embedded credentials in URL
        val embeddedCreds = TailnetEndpointLogic.parseEndpointInput(
            TailnetNodeUpsertInput(
                host = "http://user:pass@100.64.0.1:4789",
                token = "tok",
            ),
        )
        assertTrue(embeddedCreds is TailnetParseResult.Error)
        assertEquals(TailnetParseErrorCode.INVALID_URI, (embeddedCreds as TailnetParseResult.Error).code)

        // Block external host unless explicitly opted in
        val blockedExternal = TailnetEndpointLogic.parseEndpointInput(
            TailnetNodeUpsertInput(
                host = "conductor.example.com",
                port = 4789,
                token = "tok-ext",
                allowNonTailnet = false,
            ),
        )
        assertTrue(blockedExternal is TailnetParseResult.Error)
        assertEquals(TailnetParseErrorCode.OUTSIDE_TAILNET, (blockedExternal as TailnetParseResult.Error).code)

        val allowedExternal = TailnetEndpointLogic.parseEndpointInput(
            TailnetNodeUpsertInput(
                host = "conductor.example.com",
                port = 4789,
                token = "tok-ext",
                allowNonTailnet = true,
            ),
        )
        assertTrue(allowedExternal is TailnetParseResult.Ok)
        assertTrue((allowedExternal as TailnetParseResult.Ok).value.allowNonTailnet)

        // Keep existing token on edit when token is omitted
        val keptToken = TailnetEndpointLogic.parseEndpointInput(
            input = TailnetNodeUpsertInput(host = "100.64.0.1", port = DEFAULT_TAILNET_PORT, label = "Updated"),
            existingToken = "existing-secret-token",
        )
        assertTrue(keptToken is TailnetParseResult.Ok)
        assertEquals("existing-secret-token", (keptToken as TailnetParseResult.Ok).value.token)
    }

    @Test
    fun masksTokensAndRedactsSecretsFromErrorMessages() {
        assertEquals("", TailnetEndpointLogic.maskToken(""))
        assertEquals("••••••••", TailnetEndpointLogic.maskToken("short8"))
        assertEquals("abcd••••••••wxyz", TailnetEndpointLogic.maskToken("abcd123456wxyz"))
        assertEquals(
            "Auth failed for [REDACTED] on host",
            TailnetEndpointLogic.redactSecrets("Auth failed for super-secret-token on host", listOf("super-secret-token")),
        )
    }

    @Test
    fun migratesLegacySingleConnectionIntoMultiNodeState() {
        val migrated = TailnetNodeRegistryLogic.resolveInitialState(
            storedNodes = emptyList(),
            storedActiveId = null,
            legacyConfig = ConnectionConfig(
                serverUrl = "http://100.70.1.2:4789",
                bearerToken = "legacy-token-1234",
            ),
            hasPersistedNodesKey = false,
            nowProvider = { "2026-12-02T00:00:00Z" },
        )
        assertEquals(1, migrated.nodes.size)
        assertEquals("node-legacy-primary", migrated.activeNodeId)
        assertEquals("http://100.70.1.2:4789", migrated.activeConnectionConfig.serverUrl)
        assertEquals("legacy-token-1234", migrated.activeConnectionConfig.bearerToken)

        // When persisted nodes key exists and is empty, do NOT re-migrate legacy config
        val emptyPersisted = TailnetNodeRegistryLogic.resolveInitialState(
            storedNodes = emptyList(),
            storedActiveId = null,
            legacyConfig = ConnectionConfig("http://100.70.1.2:4789", "legacy-token-1234"),
            hasPersistedNodesKey = true,
        )
        assertTrue(emptyPersisted.nodes.isEmpty())
        assertNull(emptyPersisted.activeNodeId)
    }

    @Test
    fun managesMultiNodeCrudSwitchingQrImportAndRemovalFallback() {
        var seq = 1
        val idGen = { "node-${seq++}" }
        val now = { "2026-12-02T01:00:00Z" }

        // Add first device
        val add1 = TailnetNodeRegistryLogic.upsertNode(
            currentState = TailnetPersistedState(),
            input = TailnetNodeUpsertInput(
                label = "Mac Studio",
                host = "mac-studio.tail1234.ts.net",
                port = 4789,
                token = "token-mac-studio",
            ),
            activateAfterSave = true,
            idGenerator = idGen,
            nowProvider = now,
        )
        assertTrue(add1.ok)
        assertEquals("node-1", add1.state.activeNodeId)
        assertEquals(1, add1.state.nodes.size)

        // Import second device via QR URI — keeps first device intact and switches active target
        val qrAdd2 = TailnetNodeRegistryLogic.upsertFromConnectUri(
            currentState = add1.state,
            rawUri = "conductor://connect?url=http%3A%2F%2F100.88.1.5%3A4789&token=token-linux-box",
            idGenerator = idGen,
            nowProvider = now,
        )
        assertTrue(qrAdd2.ok)
        assertFalse(qrAdd2.wasExistingEndpoint)
        assertEquals(2, qrAdd2.state.nodes.size)
        assertEquals("node-2", qrAdd2.state.activeNodeId)

        // Re-scanning QR for existing endpoint updates its token without duplicating node
        val qrUpdate2 = TailnetNodeRegistryLogic.upsertFromConnectUri(
            currentState = qrAdd2.state,
            rawUri = "conductor://connect?url=http%3A%2F%2F100.88.1.5%3A4789&token=token-linux-rotated",
            idGenerator = idGen,
            nowProvider = now,
        )
        assertTrue(qrUpdate2.ok)
        assertTrue(qrUpdate2.wasExistingEndpoint)
        assertEquals(2, qrUpdate2.state.nodes.size)
        assertEquals("token-linux-rotated", qrUpdate2.state.nodes.first { it.id == "node-2" }.token)

        // Label-only edit preserves token and reports endpointChanged = false
        val labelEdit = TailnetNodeRegistryLogic.upsertNode(
            currentState = qrUpdate2.state,
            input = TailnetNodeUpsertInput(
                id = "node-2",
                label = "Ubuntu GPU",
                host = "100.88.1.5",
                port = 4789,
                scheme = TailnetEndpointScheme.HTTP,
            ),
            activateAfterSave = false,
            nowProvider = now,
        )
        assertTrue(labelEdit.ok)
        assertFalse(labelEdit.endpointChanged)
        assertEquals("Ubuntu GPU", labelEdit.node?.label)
        assertEquals("token-linux-rotated", labelEdit.node?.token)

        // Switch back to node-1
        val switched = TailnetNodeRegistryLogic.selectNode(labelEdit.state, "node-1", nowProvider = now)
        assertTrue(switched.ok)
        assertTrue(switched.endpointChanged)
        assertEquals("node-1", switched.state.activeNodeId)

        // Disconnect preserves saved nodes list
        val disconnected = TailnetNodeRegistryLogic.disconnectActive(switched.state)
        assertNull(disconnected.activeNodeId)
        assertEquals(2, disconnected.nodes.size)

        // Re-select node-1 then remove active node -> falls back to node-2
        val reselected = TailnetNodeRegistryLogic.selectNode(disconnected, "node-1", nowProvider = now).state
        val removedActive = TailnetNodeRegistryLogic.removeNode(reselected, "node-1")
        assertTrue(removedActive.ok)
        assertEquals(1, removedActive.state.nodes.size)
        assertEquals("node-2", removedActive.state.activeNodeId)

        // Remove last node -> activeNodeId becomes null
        val removedLast = TailnetNodeRegistryLogic.removeNode(removedActive.state, "node-2")
        assertTrue(removedLast.ok)
        assertTrue(removedLast.state.nodes.isEmpty())
        assertNull(removedLast.state.activeNodeId)
    }

    @Test
    fun enrichesMetadataAndUpgradesRawIpLabelFromHealthResponse() {
        val rawIpNode = TailnetNode(
            id = "node-ip",
            label = "100.90.1.4",
            host = "100.90.1.4",
            port = 4789,
            token = "tok-123",
        )
        val health = TailnetNodeHealth(
            state = TailnetNodeHealthState.ONLINE,
            hostname = "mac-mini-home",
            tailscaleIp = "100.90.1.4",
            magicDnsName = "mac-mini-home.tail1234.ts.net",
        )
        val (merged, changed) = TailnetNodeRegistryLogic.mergeHealthMetadata(rawIpNode, health)
        assertTrue(changed)
        assertEquals("mac-mini-home", merged.label)
        assertEquals("mac-mini-home", merged.hostname)
        assertEquals("mac-mini-home.tail1234.ts.net", merged.magicDnsName)

        // Custom user label must never be overwritten by hostname
        val customNode = rawIpNode.copy(label = "自宅サーバー")
        val (mergedCustom, changedCustom) = TailnetNodeRegistryLogic.mergeHealthMetadata(customNode, health)
        assertTrue(changedCustom)
        assertEquals("自宅サーバー", mergedCustom.label)
        assertEquals("mac-mini-home", mergedCustom.hostname)
    }

    @Test
    fun normalizesPersistedNodesWithLimitAndDeduplication() {
        val raw = buildList {
            add(TailnetNode(id = "local", label = "bad", host = "100.64.0.1", token = "tok"))
            add(TailnetNode(id = "dup", label = "First", host = "100.64.0.1", token = "tok1"))
            add(TailnetNode(id = "dup", label = "Second", host = "100.64.0.2", token = "tok2"))
            add(TailnetNode(id = "empty-tok", label = "NoTok", host = "100.64.0.3", token = "   "))
            for (i in 1..MAX_TAILNET_NODES + 5) {
                add(TailnetNode(id = "n-$i", label = "Node $i", host = "100.64.0.${(i % 200) + 1}", token = "tok-$i"))
            }
        }
        val normalized = TailnetNodeRegistryLogic.normalizePersistedNodes(raw, fallbackNow = "2026-12-02T00:00:00Z")
        assertEquals(MAX_TAILNET_NODES, normalized.size)
        assertFalse(normalized.any { it.id == "local" })
        assertFalse(normalized.any { it.id == "empty-tok" })
        assertEquals(1, normalized.count { it.id == "dup" })
    }

    @Test
    fun probesNodeHealthOnlineAuthErrorRedirectAndBoundaryBlock() = runBlocking {
        val server = SimpleHealthMockServer()
        server.start()
        val api = ConductorApiClient(healthTimeoutMs = 2_000L)
        try {
            val validToken = "valid-node-token-9999"
            server.handler = { path, authHeader, out ->
                when (path) {
                    "/api/health" -> {
                        val body = """{"ok":true,"service":"conductor-remote-bridge","version":"0.1.0","hostname":"mac-studio","tailscaleIp":"100.64.0.10","magicDnsName":"mac-studio.tail.ts.net","capabilities":{"terminalWs":true,"browserProxy":true}}"""
                        writeHttp(out, 200, "OK", body)
                    }
                    "/api/snapshot" -> {
                        if (authHeader == "Bearer $validToken") {
                            writeHttp(out, 200, "OK", """{"projects":[],"tasks":[],"messages":[],"activeChatSessionId":"s1"}""")
                        } else {
                            writeHttp(out, 401, "Unauthorized", """{"ok":false,"error":"Unauthorized"}""")
                        }
                    }
                    else -> writeHttp(out, 404, "Not Found", """{"ok":false}""")
                }
            }

            // 1. Online with valid token
            val onlineNode = TailnetNode(
                id = "n-ok",
                label = "Local Mock",
                host = "127.0.0.1",
                port = server.port,
                token = validToken,
            )
            val onlineHealth = api.checkNodeHealth(onlineNode)
            assertEquals(TailnetNodeHealthState.ONLINE, onlineHealth.state)
            assertEquals(true, onlineHealth.authenticated)
            assertEquals("mac-studio", onlineHealth.hostname)
            assertEquals("100.64.0.10", onlineHealth.tailscaleIp)
            assertEquals("mac-studio.tail.ts.net", onlineHealth.magicDnsName)
            assertNotNull(onlineHealth.latencyMs)

            // 2. Auth error with wrong token
            val badTokenNode = onlineNode.copy(id = "n-auth", token = "wrong-token-123456")
            val authHealth = api.checkNodeHealth(badTokenNode)
            assertEquals(TailnetNodeHealthState.AUTH_ERROR, authHealth.state)
            assertEquals(false, authHealth.authenticated)
            assertTrue(authHealth.error.orEmpty().contains("401"))

            // 3. Redirect rejected without following
            server.handler = { _, _, out ->
                val res = "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:${server.port}/evil\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                out.write(res.toByteArray())
                out.flush()
            }
            val redirectHealth = api.checkNodeHealth(onlineNode)
            assertEquals(TailnetNodeHealthState.OFFLINE, redirectHealth.state)
            assertTrue(redirectHealth.error.orEmpty().contains("302"))

            // 4. External host blocked before network request when allowNonTailnet == false
            val externalNode = TailnetNode(
                id = "n-ext",
                label = "External",
                host = "example.com",
                port = 4789,
                token = "secret-ext-token",
                allowNonTailnet = false,
            )
            val blockedHealth = api.checkNodeHealth(externalNode)
            assertEquals(TailnetNodeHealthState.OFFLINE, blockedHealth.state)
            assertFalse(blockedHealth.error.orEmpty().contains("secret-ext-token"))
            assertTrue(blockedHealth.error.orEmpty().contains("Tailnet"))
        } finally {
            api.close()
            server.stop()
        }
    }

    private fun writeHttp(out: OutputStream, status: Int, reason: String, jsonBody: String) {
        val bytes = jsonBody.toByteArray(Charsets.UTF_8)
        val header =
            "HTTP/1.1 $status $reason\r\nContent-Type: application/json\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n"
        out.write(header.toByteArray(Charsets.UTF_8))
        out.write(bytes)
        out.flush()
    }

    private class SimpleHealthMockServer {
        private val serverSocket = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
        private val executor = Executors.newCachedThreadPool()

        @Volatile
        private var running = true

        @Volatile
        var handler: (path: String, authHeader: String?, out: OutputStream) -> Unit = { _, _, _ -> }

        val port: Int get() = serverSocket.localPort

        fun start() {
            executor.execute {
                while (running && !serverSocket.isClosed) {
                    val sock = runCatching { serverSocket.accept() }.getOrNull() ?: break
                    executor.execute {
                        sock.use { s ->
                            runCatching {
                                val reader = BufferedReader(InputStreamReader(s.getInputStream(), Charsets.UTF_8))
                                val reqLine = reader.readLine() ?: return@runCatching
                                val path = reqLine.split(" ").getOrNull(1).orEmpty()
                                var auth: String? = null
                                while (true) {
                                    val line = reader.readLine() ?: break
                                    if (line.isEmpty()) break
                                    if (line.startsWith("Authorization:", ignoreCase = true)) {
                                        auth = line.substringAfter(':').trim()
                                    }
                                }
                                handler(path, auth, s.getOutputStream())
                            }
                        }
                    }
                }
            }
        }

        fun stop() {
            running = false
            runCatching { serverSocket.close() }
            executor.shutdownNow()
        }
    }
}
