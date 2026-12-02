package dev.conductor.mobile.data

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import dev.conductor.mobile.model.ConnectionConfig
import dev.conductor.mobile.model.TailnetNode
import dev.conductor.mobile.model.TailnetNodeRegistryLogic
import dev.conductor.mobile.model.TailnetPersistedState
import dev.conductor.mobile.model.ThemeMode
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

private val Context.conductorDataStore: DataStore<Preferences> by preferencesDataStore(
    name = "conductor_remote_prefs",
)

class ConnectionStore(private val context: Context) {
    private object Keys {
        val SERVER_URL = stringPreferencesKey("server_url")
        val BEARER_TOKEN = stringPreferencesKey("bearer_token")
        val TAILNET_NODES_JSON = stringPreferencesKey("tailnet_nodes_json")
        val ACTIVE_TAILNET_NODE_ID = stringPreferencesKey("active_tailnet_node_id")
        val THEME_MODE = stringPreferencesKey("theme_mode")
        val GROUP_TASKS_BY_PROJECT = booleanPreferencesKey("group_tasks_by_project")
    }

    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
        coerceInputValues = true
        encodeDefaults = true
    }

    private fun decodeTailnetState(prefs: Preferences): TailnetPersistedState {
        val rawNodesJson = prefs[Keys.TAILNET_NODES_JSON]
        val hasPersistedNodesKey = rawNodesJson != null
        val decodedNodes = if (!rawNodesJson.isNullOrBlank()) {
            runCatching { json.decodeFromString<List<TailnetNode>>(rawNodesJson) }.getOrDefault(emptyList())
        } else {
            emptyList()
        }
        val legacyConfig = ConnectionConfig(
            serverUrl = prefs[Keys.SERVER_URL].orEmpty(),
            bearerToken = prefs[Keys.BEARER_TOKEN].orEmpty(),
        )
        return TailnetNodeRegistryLogic.resolveInitialState(
            storedNodes = decodedNodes,
            storedActiveId = prefs[Keys.ACTIVE_TAILNET_NODE_ID],
            legacyConfig = legacyConfig,
            hasPersistedNodesKey = hasPersistedNodesKey,
        )
    }

    private fun writeTailnetState(
        prefs: androidx.datastore.preferences.core.MutablePreferences,
        state: TailnetPersistedState,
    ): TailnetPersistedState {
        val normalizedNodes = TailnetNodeRegistryLogic.normalizePersistedNodes(state.nodes)
        val validActiveId = state.activeNodeId?.trim()?.takeIf { id ->
            normalizedNodes.any { it.id == id }
        }
        val activeNode = validActiveId?.let { id -> normalizedNodes.firstOrNull { it.id == id } }
        val encodedNodes = json.encodeToString(normalizedNodes)

        prefs[Keys.TAILNET_NODES_JSON] = encodedNodes
        if (validActiveId != null) {
            prefs[Keys.ACTIVE_TAILNET_NODE_ID] = validActiveId
        } else {
            prefs.remove(Keys.ACTIVE_TAILNET_NODE_ID)
        }
        if (activeNode != null) {
            prefs[Keys.SERVER_URL] = activeNode.baseUrl
            prefs[Keys.BEARER_TOKEN] = activeNode.token.trim()
        } else {
            prefs.remove(Keys.SERVER_URL)
            prefs.remove(Keys.BEARER_TOKEN)
        }
        return TailnetPersistedState(nodes = normalizedNodes, activeNodeId = validActiveId)
    }

    val tailnetStateFlow: Flow<TailnetPersistedState> = context.conductorDataStore.data.map { prefs ->
        decodeTailnetState(prefs)
    }

    val configFlow: Flow<ConnectionConfig> = tailnetStateFlow.map { it.activeConnectionConfig }

    val themeModeFlow: Flow<ThemeMode> = context.conductorDataStore.data.map { prefs ->
        ThemeMode.fromStorageValue(prefs[Keys.THEME_MODE])
    }

    val groupTasksByProjectFlow: Flow<Boolean> = context.conductorDataStore.data.map { prefs ->
        prefs[Keys.GROUP_TASKS_BY_PROJECT] ?: false
    }

    /**
     * Atomically reads the latest persisted Tailnet state, applies [transform], and commits it
     * within a single DataStore transaction to prevent races across startup deep links, rapid QR scans,
     * and background health metadata enrichment.
     */
    suspend fun <R> mutateTailnetState(
        transform: (TailnetPersistedState) -> Pair<TailnetPersistedState, R>,
    ): R {
        var resultHolder: R? = null
        context.conductorDataStore.edit { prefs ->
            val current = decodeTailnetState(prefs)
            val (nextState, result) = transform(current)
            writeTailnetState(prefs, nextState)
            resultHolder = result
        }
        @Suppress("UNCHECKED_CAST")
        return resultHolder as R
    }

    suspend fun saveTailnetState(state: TailnetPersistedState) {
        context.conductorDataStore.edit { prefs ->
            writeTailnetState(prefs, state)
        }
    }

    suspend fun save(config: ConnectionConfig) {
        context.conductorDataStore.edit { prefs ->
            prefs[Keys.SERVER_URL] = config.serverUrl.trim().trimEnd('/')
            prefs[Keys.BEARER_TOKEN] = config.bearerToken.trim()
        }
    }

    suspend fun saveThemeMode(mode: ThemeMode) {
        context.conductorDataStore.edit { prefs ->
            prefs[Keys.THEME_MODE] = mode.storageValue
        }
    }

    suspend fun saveGroupTasksByProject(enabled: Boolean) {
        context.conductorDataStore.edit { prefs ->
            prefs[Keys.GROUP_TASKS_BY_PROJECT] = enabled
        }
    }

    suspend fun clear() {
        context.conductorDataStore.edit { prefs ->
            prefs.remove(Keys.ACTIVE_TAILNET_NODE_ID)
            prefs.remove(Keys.SERVER_URL)
            prefs.remove(Keys.BEARER_TOKEN)
        }
    }
}
