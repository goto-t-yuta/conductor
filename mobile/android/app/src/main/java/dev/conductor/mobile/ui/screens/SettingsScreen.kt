package dev.conductor.mobile.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Contrast
import androidx.compose.material.icons.filled.Hub
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.conductor.mobile.model.AppSnapshot
import dev.conductor.mobile.model.AppUpdateState
import dev.conductor.mobile.model.ConnectionConfig
import dev.conductor.mobile.model.StreamTransportState
import dev.conductor.mobile.model.TailnetNode
import dev.conductor.mobile.model.TailnetNodeHealth
import dev.conductor.mobile.model.TailnetNodeHealthState
import dev.conductor.mobile.model.ThemeMode
import dev.conductor.mobile.ui.components.AppUpdateCard
import dev.conductor.mobile.ui.components.ConductorCard
import dev.conductor.mobile.ui.components.TailnetNodeCard
import dev.conductor.mobile.ui.components.ThemeModeSelector
import dev.conductor.mobile.ui.components.transportStatusColor
import dev.conductor.mobile.ui.theme.ConductorTheme

@Composable
fun SettingsScreen(
    config: ConnectionConfig,
    tailnetNodes: List<TailnetNode>,
    activeNodeId: String?,
    nodeHealthById: Map<String, TailnetNodeHealth>,
    isCheckingAllNodes: Boolean,
    switchingNodeId: String?,
    themeMode: ThemeMode,
    transportState: StreamTransportState,
    transportDetail: String,
    snapshot: AppSnapshot?,
    appUpdate: AppUpdateState,
    onSelectThemeMode: (ThemeMode) -> Unit,
    onCheckForUpdates: () -> Unit,
    onDownloadAndInstallUpdate: () -> Unit,
    onCancelUpdateDownload: () -> Unit,
    onInstallDownloadedApk: () -> Unit,
    onOpenUnknownSourcesSettings: () -> Unit,
    onOpenReleasePage: (String?) -> Unit,
    onOpenQrScanner: () -> Unit,
    onOpenAddNode: () -> Unit,
    onOpenEditNode: (TailnetNode) -> Unit,
    onRequestDeleteNode: (TailnetNode) -> Unit,
    onSelectNode: (String) -> Unit,
    onCheckNodeHealth: (String) -> Unit,
    onCheckAllNodesHealth: () -> Unit,
    onReconnect: () -> Unit,
    onDisconnect: () -> Unit,
    focusAppUpdateNonce: Long = 0L,
) {
    val colors = ConductorTheme.colors
    val activeNode = activeNodeId?.let { id -> tailnetNodes.firstOrNull { it.id == id } }
    val onlineCount = tailnetNodes.count { nodeHealthById[it.id]?.state == TailnetNodeHealthState.ONLINE }
    val scrollState = rememberScrollState()
    val prioritizeAppUpdate = appUpdate.shouldPrioritizeInSettings
    var appUpdateCardY by remember { mutableIntStateOf(0) }

    LaunchedEffect(focusAppUpdateNonce, prioritizeAppUpdate) {
        if (focusAppUpdateNonce > 0L) {
            val targetY = if (prioritizeAppUpdate) 0 else appUpdateCardY
            scrollState.animateScrollTo(targetY.coerceAtLeast(0))
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.surfaceSecondary),
    ) {
        // Desktop-aligned flat header
        Column(modifier = Modifier.background(colors.canvas)) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(
                    imageVector = Icons.Default.Settings,
                    contentDescription = null,
                    tint = colors.indigo,
                    modifier = Modifier.size(18.dp),
                )
                Text(
                    text = "Settings",
                    fontSize = 15.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = colors.textPrimary,
                )
            }
            HorizontalDivider(thickness = 1.dp, color = colors.borderSubtle)
        }

        Column(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .verticalScroll(scrollState)
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (prioritizeAppUpdate) {
                AppUpdateCard(
                    appUpdate = appUpdate,
                    onCheckForUpdates = onCheckForUpdates,
                    onDownloadAndInstall = onDownloadAndInstallUpdate,
                    onCancelDownload = onCancelUpdateDownload,
                    onInstallDownloaded = onInstallDownloadedApk,
                    onOpenUnknownSourcesSettings = onOpenUnknownSourcesSettings,
                    onOpenReleasePage = onOpenReleasePage,
                    modifier = Modifier.onGloballyPositioned { coords ->
                        appUpdateCardY = coords.positionInParent().y.toInt()
                    },
                )
            }

            // Active Connection Status Card
            ConductorCard(
                modifier = Modifier.fillMaxWidth(),
                cornerRadius = 14.dp,
            ) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(9.dp)
                                .clip(CircleShape)
                                .background(transportStatusColor(transportState)),
                        )
                        Text(
                            text = activeNode?.label ?: "接続ステータス",
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = colors.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        val (statusText, statusBg, statusFg) = when (transportState) {
                            StreamTransportState.CONNECTED_SSE -> Triple("Live SSE", colors.emeraldBg, colors.emeraldText)
                            StreamTransportState.CONNECTED_POLLING -> Triple("Polling", colors.amberBg, colors.amberText)
                            StreamTransportState.CONNECTING -> Triple("接続中", colors.amberBg, colors.amberText)
                            StreamTransportState.ERROR -> Triple("エラー", colors.roseBg, colors.roseText)
                            StreamTransportState.DISCONNECTED -> Triple("未接続", colors.surfaceSubtle, colors.textMuted)
                        }
                        Surface(
                            color = statusBg,
                            shape = RoundedCornerShape(99.dp),
                        ) {
                            Text(
                                text = statusText,
                                fontSize = 10.5.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = statusFg,
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                            )
                        }
                    }

                    if (activeNode != null) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Text(
                                text = activeNode.baseUrl,
                                fontSize = 11.5.sp,
                                fontFamily = FontFamily.Monospace,
                                color = colors.textMuted,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false),
                            )
                            Surface(
                                color = colors.surfaceSubtle,
                                shape = RoundedCornerShape(5.dp),
                            ) {
                                Text(
                                    text = activeNode.hostKind.displayLabel,
                                    fontSize = 10.sp,
                                    fontWeight = FontWeight.Medium,
                                    color = colors.textMuted,
                                    modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp),
                                )
                            }
                        }
                    } else if (config.serverUrl.isNotBlank()) {
                        Text(
                            text = config.serverUrl,
                            fontSize = 11.5.sp,
                            fontFamily = FontFamily.Monospace,
                            color = colors.textMuted,
                        )
                    }

                    Text(
                        text = transportDetail,
                        fontSize = 12.5.sp,
                        color = colors.textSecondary,
                    )

                    if (snapshot != null) {
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            StatPill(label = "Projects", value = "${snapshot.projects.size}")
                            StatPill(label = "Tasks", value = "${snapshot.tasks.size}")
                            if (snapshot.connectionStatus.isNotBlank()) {
                                StatPill(label = "Engine", value = snapshot.connectionStatus)
                            }
                        }
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        OutlinedButton(
                            onClick = onReconnect,
                            shape = RoundedCornerShape(10.dp),
                            border = BorderStroke(1.dp, colors.borderStrong),
                            modifier = Modifier.weight(1f),
                        ) {
                            Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(15.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text("再接続", fontSize = 12.5.sp)
                        }
                        Button(
                            onClick = onDisconnect,
                            shape = RoundedCornerShape(10.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = colors.rose,
                                contentColor = Color.White,
                            ),
                            modifier = Modifier.weight(1f),
                        ) {
                            Text("切断", fontSize = 12.5.sp)
                        }
                    }
                }
            }

            // Tailnet Multi-Node Management Card
            ConductorCard(
                modifier = Modifier.fillMaxWidth(),
                cornerRadius = 14.dp,
            ) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(7.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Default.Hub,
                            contentDescription = null,
                            tint = colors.indigo,
                            modifier = Modifier.size(17.dp),
                        )
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "Tailnet 接続先端末",
                                fontSize = 13.5.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = colors.textPrimary,
                            )
                            if (tailnetNodes.isNotEmpty()) {
                                Text(
                                    text = "$onlineCount/${tailnetNodes.size} 台オンライン",
                                    fontSize = 11.sp,
                                    color = colors.textMuted,
                                )
                            }
                        }
                        if (tailnetNodes.isNotEmpty()) {
                            OutlinedButton(
                                onClick = onCheckAllNodesHealth,
                                enabled = !isCheckingAllNodes,
                                shape = RoundedCornerShape(8.dp),
                                border = BorderStroke(1.dp, colors.borderStrong),
                                contentPadding = PaddingValues(horizontal = 9.dp, vertical = 5.dp),
                            ) {
                                if (isCheckingAllNodes) {
                                    CircularProgressIndicator(
                                        modifier = Modifier.size(12.dp),
                                        strokeWidth = 1.8.dp,
                                        color = colors.indigo,
                                    )
                                } else {
                                    Icon(
                                        imageVector = Icons.Default.Refresh,
                                        contentDescription = null,
                                        modifier = Modifier.size(13.dp),
                                    )
                                }
                                Spacer(modifier = Modifier.width(4.dp))
                                Text("すべて確認", fontSize = 11.sp)
                            }
                        }
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        OutlinedButton(
                            onClick = onOpenQrScanner,
                            shape = RoundedCornerShape(10.dp),
                            border = BorderStroke(1.dp, colors.indigoBorder),
                            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 8.dp),
                            modifier = Modifier.weight(1f),
                        ) {
                            Icon(
                                Icons.Default.QrCodeScanner,
                                contentDescription = null,
                                tint = colors.indigoText,
                                modifier = Modifier.size(15.dp),
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(
                                text = "QR で追加",
                                fontSize = 12.sp,
                                color = colors.indigoText,
                            )
                        }

                        Button(
                            onClick = onOpenAddNode,
                            shape = RoundedCornerShape(10.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = colors.indigoAction,
                                contentColor = Color.White,
                            ),
                            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 8.dp),
                            modifier = Modifier.weight(1f),
                        ) {
                            Icon(
                                Icons.Default.Add,
                                contentDescription = null,
                                modifier = Modifier.size(15.dp),
                            )
                            Spacer(modifier = Modifier.width(5.dp))
                            Text("端末を追加", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }

                    if (tailnetNodes.isEmpty()) {
                        Surface(
                            color = colors.surfaceSecondary,
                            shape = RoundedCornerShape(10.dp),
                            border = BorderStroke(1.dp, colors.borderSubtle),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                text = "登録済みの端末がありません。QR スキャンまたは「端末を追加」から登録できます。",
                                fontSize = 12.sp,
                                color = colors.textMuted,
                                modifier = Modifier.padding(12.dp),
                            )
                        }
                    } else {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            tailnetNodes.forEach { node ->
                                TailnetNodeCard(
                                    node = node,
                                    health = nodeHealthById[node.id] ?: TailnetNodeHealth(),
                                    isActive = node.id == activeNodeId,
                                    isSwitching = switchingNodeId == node.id,
                                    onConnect = { onSelectNode(node.id) },
                                    onCheckHealth = { onCheckNodeHealth(node.id) },
                                    onEdit = { onOpenEditNode(node) },
                                    onDelete = { onRequestDeleteNode(node) },
                                )
                            }
                        }
                    }
                }
            }

            // Appearance / Theme Switcher Card
            ConductorCard(
                modifier = Modifier.fillMaxWidth(),
                cornerRadius = 14.dp,
            ) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(7.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Default.Contrast,
                            contentDescription = null,
                            tint = colors.indigo,
                            modifier = Modifier.size(16.dp),
                        )
                        Text(
                            text = "テーマ・外観",
                            fontSize = 13.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = colors.textPrimary,
                        )
                    }

                    ThemeModeSelector(
                        selectedMode = themeMode,
                        onSelectMode = onSelectThemeMode,
                    )
                }
            }

            // App Update Card (GitHub Releases standalone check + in-app APK download/install)
            if (!prioritizeAppUpdate) {
                AppUpdateCard(
                    appUpdate = appUpdate,
                    onCheckForUpdates = onCheckForUpdates,
                    onDownloadAndInstall = onDownloadAndInstallUpdate,
                    onCancelDownload = onCancelUpdateDownload,
                    onInstallDownloaded = onInstallDownloadedApk,
                    onOpenUnknownSourcesSettings = onOpenUnknownSourcesSettings,
                    onOpenReleasePage = onOpenReleasePage,
                    modifier = Modifier.onGloballyPositioned { coords ->
                        appUpdateCardY = coords.positionInParent().y.toInt()
                    },
                )
            }
        }
    }
}

@Composable
private fun StatPill(label: String, value: String) {
    val colors = ConductorTheme.colors
    Surface(
        color = colors.surfaceSubtle,
        shape = RoundedCornerShape(7.dp),
        border = BorderStroke(1.dp, colors.borderSubtle),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = label,
                fontSize = 10.5.sp,
                color = colors.textMuted,
            )
            Text(
                text = value,
                fontSize = 10.5.sp,
                fontWeight = FontWeight.SemiBold,
                color = colors.textPrimary,
            )
        }
    }
}
