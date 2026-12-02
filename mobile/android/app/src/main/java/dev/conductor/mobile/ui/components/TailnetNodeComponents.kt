package dev.conductor.mobile.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.ContentPaste
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.Dns
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Error
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.Hub
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.conductor.mobile.data.ConnectionTestResult
import dev.conductor.mobile.model.ConnectUriParser
import dev.conductor.mobile.model.DEFAULT_TAILNET_PORT
import dev.conductor.mobile.model.StreamTransportState
import dev.conductor.mobile.model.TailnetEndpointLogic
import dev.conductor.mobile.model.TailnetEndpointScheme
import dev.conductor.mobile.model.TailnetNode
import dev.conductor.mobile.model.TailnetNodeHealth
import dev.conductor.mobile.model.TailnetNodeHealthState
import dev.conductor.mobile.model.TailnetNodeMutationResult
import dev.conductor.mobile.model.TailnetNodeUpsertInput
import dev.conductor.mobile.ui.theme.ConductorTheme
import java.net.URI

sealed interface TailnetEditorMode {
    data object Add : TailnetEditorMode
    data class Edit(val node: TailnetNode) : TailnetEditorMode
}

@Composable
fun tailnetHealthColor(state: TailnetNodeHealthState): Color {
    val colors = ConductorTheme.colors
    return when (state) {
        TailnetNodeHealthState.ONLINE -> colors.emerald
        TailnetNodeHealthState.CHECKING -> colors.indigo
        TailnetNodeHealthState.AUTH_ERROR -> colors.amber
        TailnetNodeHealthState.OFFLINE -> colors.rose
        TailnetNodeHealthState.UNKNOWN -> colors.textSubtle
    }
}

@Composable
fun TailnetHealthBadge(
    health: TailnetNodeHealth,
    modifier: Modifier = Modifier,
) {
    val colors = ConductorTheme.colors
    val (bg, border, fg, dot) = when (health.state) {
        TailnetNodeHealthState.ONLINE -> QuadColors(colors.emeraldBg, colors.emeraldBorder, colors.emeraldText, colors.emerald)
        TailnetNodeHealthState.CHECKING -> QuadColors(colors.indigoBg, colors.indigoBorder, colors.indigoText, colors.indigo)
        TailnetNodeHealthState.AUTH_ERROR -> QuadColors(colors.amberBg, colors.amberBorder, colors.amberText, colors.amber)
        TailnetNodeHealthState.OFFLINE -> QuadColors(colors.roseBg, colors.roseBorder, colors.roseText, colors.rose)
        TailnetNodeHealthState.UNKNOWN -> QuadColors(colors.surfaceSubtle, colors.borderSubtle, colors.textMuted, colors.textSubtle)
    }
    val text = buildString {
        append(health.state.displayLabel)
        if (health.state == TailnetNodeHealthState.ONLINE && health.latencyMs != null) {
            append(" · ${health.latencyMs}ms")
        }
    }
    Surface(
        color = bg,
        shape = RoundedCornerShape(99.dp),
        border = BorderStroke(1.dp, border),
        modifier = modifier,
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            if (health.state == TailnetNodeHealthState.CHECKING) {
                CircularProgressIndicator(
                    modifier = Modifier.size(9.dp),
                    strokeWidth = 1.5.dp,
                    color = dot,
                )
            } else {
                Box(
                    modifier = Modifier
                        .size(6.dp)
                        .clip(CircleShape)
                        .background(dot),
                )
            }
            Text(
                text = text,
                fontSize = 10.sp,
                fontWeight = FontWeight.Medium,
                color = fg,
                maxLines = 1,
            )
        }
    }
}

private data class QuadColors(
    val bg: Color,
    val border: Color,
    val fg: Color,
    val dot: Color,
)

/**
 * Compact active-device switcher pill for screen headers, aligned with desktop `UnifiedChat.tsx`.
 */
@Composable
fun TailnetNodeSwitcherPill(
    activeNode: TailnetNode?,
    nodeCount: Int,
    transportState: StreamTransportState,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = ConductorTheme.colors
    val hasError = transportState == StreamTransportState.ERROR
    val containerColor = if (hasError) colors.amberBg else colors.indigoBg
    val borderColor = if (hasError) colors.amberBorder else colors.indigoBorder
    val contentColor = if (hasError) colors.amberText else colors.indigoText
    val label = activeNode?.label?.ifBlank { activeNode.host } ?: "端末を選択"

    Surface(
        color = containerColor,
        shape = RoundedCornerShape(99.dp),
        border = BorderStroke(1.dp, borderColor),
        modifier = modifier
            .clip(RoundedCornerShape(99.dp))
            .semantics { contentDescription = "接続先端末を切り替え: $label" }
            .clickable(role = Role.Button, onClick = onClick),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(7.dp)
                    .clip(CircleShape)
                    .background(transportStatusColor(transportState)),
            )
            Icon(
                imageVector = Icons.Default.Dns,
                contentDescription = null,
                tint = contentColor,
                modifier = Modifier.size(13.dp),
            )
            Text(
                text = label,
                fontSize = 11.5.sp,
                fontWeight = FontWeight.SemiBold,
                color = contentColor,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.widthIn(max = 128.dp),
            )
            if (nodeCount > 1) {
                Text(
                    text = "($nodeCount)",
                    fontSize = 10.sp,
                    fontWeight = FontWeight.Medium,
                    color = contentColor.copy(alpha = 0.8f),
                    maxLines = 1,
                )
            }
            Icon(
                imageVector = Icons.Default.ExpandMore,
                contentDescription = null,
                tint = contentColor.copy(alpha = 0.8f),
                modifier = Modifier.size(14.dp),
            )
        }
    }
}

/**
 * Modal bottom sheet for quickly viewing all saved Tailnet devices, probing health,
 * and switching the active connection target with one tap.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TailnetNodeSwitcherSheet(
    nodes: List<TailnetNode>,
    activeNodeId: String?,
    nodeHealthById: Map<String, TailnetNodeHealth>,
    isCheckingAll: Boolean,
    switchingNodeId: String?,
    onSelectNode: (String) -> Unit,
    onCheckNodeHealth: (String) -> Unit,
    onCheckAllHealth: () -> Unit,
    onAddViaQr: () -> Unit,
    onAddManually: () -> Unit,
    onOpenManageSettings: () -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = ConductorTheme.colors
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val onlineCount = nodes.count { nodeHealthById[it.id]?.state == TailnetNodeHealthState.ONLINE }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = colors.card,
        contentColor = colors.textPrimary,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 16.dp)
                .padding(bottom = 18.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(
                    imageVector = Icons.Default.Hub,
                    contentDescription = null,
                    tint = colors.indigo,
                    modifier = Modifier.size(18.dp),
                )
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "Tailnet 接続先端末",
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = colors.textPrimary,
                    )
                    if (nodes.isNotEmpty()) {
                        Text(
                            text = "$onlineCount/${nodes.size} 台オンライン",
                            fontSize = 11.5.sp,
                            color = colors.textMuted,
                        )
                    }
                }
                if (nodes.isNotEmpty()) {
                    OutlinedButton(
                        onClick = onCheckAllHealth,
                        enabled = !isCheckingAll,
                        shape = RoundedCornerShape(9.dp),
                        border = BorderStroke(1.dp, colors.borderStrong),
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
                    ) {
                        if (isCheckingAll) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(13.dp),
                                strokeWidth = 1.8.dp,
                                color = colors.indigo,
                            )
                        } else {
                            Icon(
                                imageVector = Icons.Default.Refresh,
                                contentDescription = null,
                                modifier = Modifier.size(14.dp),
                            )
                        }
                        Spacer(modifier = Modifier.width(5.dp))
                        Text("すべて確認", fontSize = 11.5.sp)
                    }
                }
            }

            if (nodes.isEmpty()) {
                Surface(
                    color = colors.surfaceSecondary,
                    shape = RoundedCornerShape(12.dp),
                    border = BorderStroke(1.dp, colors.borderSubtle),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        text = "登録済みの Tailnet 端末がありません。QR スキャンまたは手動追加で登録してください。",
                        fontSize = 12.5.sp,
                        color = colors.textMuted,
                        modifier = Modifier.padding(14.dp),
                    )
                }
            } else {
                LazyColumn(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 340.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    items(nodes, key = { it.id }) { node ->
                        val isActive = node.id == activeNodeId
                        val health = nodeHealthById[node.id] ?: TailnetNodeHealth()
                        val isChecking = health.state == TailnetNodeHealthState.CHECKING
                        val isSwitching = switchingNodeId == node.id

                        Surface(
                            color = if (isActive) colors.indigoBg else colors.surfaceSecondary,
                            shape = RoundedCornerShape(12.dp),
                            border = BorderStroke(
                                1.dp,
                                if (isActive) colors.indigoBorder else colors.border,
                            ),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .clickable {
                                    onSelectNode(node.id)
                                    onDismiss()
                                },
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 12.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(9.dp)
                                        .clip(CircleShape)
                                        .background(tailnetHealthColor(health.state)),
                                )
                                Column(
                                    modifier = Modifier.weight(1f),
                                    verticalArrangement = Arrangement.spacedBy(3.dp),
                                ) {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        Text(
                                            text = node.label,
                                            fontSize = 13.5.sp,
                                            fontWeight = FontWeight.SemiBold,
                                            color = colors.textPrimary,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier.weight(1f, fill = false),
                                        )
                                        TailnetHealthBadge(health = health)
                                    }
                                    Text(
                                        text = "${node.baseUrl} · ${node.hostKind.displayLabel}",
                                        fontSize = 11.sp,
                                        fontFamily = FontFamily.Monospace,
                                        color = colors.textMuted,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    if (!health.error.isNullOrBlank()) {
                                        Text(
                                            text = health.error,
                                            fontSize = 10.5.sp,
                                            color = colors.roseText,
                                            maxLines = 2,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }

                                IconButton(
                                    onClick = { onCheckNodeHealth(node.id) },
                                    enabled = !isChecking,
                                    modifier = Modifier.size(32.dp),
                                ) {
                                    if (isChecking) {
                                        CircularProgressIndicator(
                                            modifier = Modifier.size(15.dp),
                                            strokeWidth = 2.dp,
                                            color = colors.indigo,
                                        )
                                    } else {
                                        Icon(
                                            imageVector = Icons.Default.Refresh,
                                            contentDescription = "疎通確認",
                                            tint = colors.textMuted,
                                            modifier = Modifier.size(17.dp),
                                        )
                                    }
                                }

                                if (isSwitching) {
                                    CircularProgressIndicator(
                                        modifier = Modifier.size(16.dp),
                                        strokeWidth = 2.dp,
                                        color = colors.indigo,
                                    )
                                } else if (isActive) {
                                    Icon(
                                        imageVector = Icons.Default.Check,
                                        contentDescription = "接続中",
                                        tint = colors.indigo,
                                        modifier = Modifier.size(18.dp),
                                    )
                                }
                            }
                        }
                    }
                }
            }

            HorizontalDivider(thickness = 1.dp, color = colors.borderSubtle)

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedButton(
                    onClick = {
                        onDismiss()
                        onAddViaQr()
                    },
                    shape = RoundedCornerShape(10.dp),
                    border = BorderStroke(1.dp, colors.indigoBorder),
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 8.dp),
                    modifier = Modifier.weight(1f),
                ) {
                    Icon(
                        imageVector = Icons.Default.QrCodeScanner,
                        contentDescription = null,
                        tint = colors.indigoText,
                        modifier = Modifier.size(15.dp),
                    )
                    Spacer(modifier = Modifier.width(5.dp))
                    Text("QR で追加", fontSize = 12.sp, color = colors.indigoText)
                }

                OutlinedButton(
                    onClick = {
                        onDismiss()
                        onAddManually()
                    },
                    shape = RoundedCornerShape(10.dp),
                    border = BorderStroke(1.dp, colors.borderStrong),
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 8.dp),
                    modifier = Modifier.weight(1f),
                ) {
                    Icon(
                        imageVector = Icons.Default.Add,
                        contentDescription = null,
                        modifier = Modifier.size(15.dp),
                    )
                    Spacer(modifier = Modifier.width(5.dp))
                    Text("端末を追加", fontSize = 12.sp)
                }
            }

            TextButton(
                onClick = {
                    onDismiss()
                    onOpenManageSettings()
                },
                modifier = Modifier.fillMaxWidth(),
            ) {
                Icon(
                    imageVector = Icons.Default.Settings,
                    contentDescription = null,
                    tint = colors.indigoText,
                    modifier = Modifier.size(15.dp),
                )
                Spacer(modifier = Modifier.width(6.dp))
                Text(
                    text = "Settings で端末を管理",
                    fontSize = 12.5.sp,
                    fontWeight = FontWeight.Medium,
                    color = colors.indigoText,
                )
            }
        }
    }
}

/**
 * Full device card used in SettingsScreen and SetupScreen saved-nodes list.
 */
@Composable
fun TailnetNodeCard(
    node: TailnetNode,
    health: TailnetNodeHealth,
    isActive: Boolean,
    isSwitching: Boolean,
    onConnect: () -> Unit,
    onCheckHealth: () -> Unit,
    onEdit: () -> Unit,
    onDelete: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = ConductorTheme.colors
    val isChecking = health.state == TailnetNodeHealthState.CHECKING

    ConductorCard(
        containerColor = if (isActive) colors.indigoBg else colors.surfaceSecondary,
        borderColor = if (isActive) colors.indigoBorder else colors.border,
        cornerRadius = 12.dp,
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.Top,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(32.dp)
                        .clip(RoundedCornerShape(9.dp))
                        .background(if (isActive) colors.indigoAction.copy(alpha = 0.16f) else colors.surfaceSubtle),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        imageVector = Icons.Default.Dns,
                        contentDescription = null,
                        tint = if (isActive) colors.indigoText else colors.textMuted,
                        modifier = Modifier.size(17.dp),
                    )
                }

                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = node.label,
                            fontSize = 13.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = colors.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                        TailnetHealthBadge(health = health)
                    }

                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = node.baseUrl,
                            fontSize = 11.5.sp,
                            fontFamily = FontFamily.Monospace,
                            color = colors.textSecondary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                        Surface(
                            color = if (node.isTailnetBoundary) colors.surfaceSubtle else colors.amberBg,
                            shape = RoundedCornerShape(5.dp),
                        ) {
                            Text(
                                text = node.hostKind.displayLabel,
                                fontSize = 9.5.sp,
                                fontWeight = FontWeight.Medium,
                                color = if (node.isTailnetBoundary) colors.textMuted else colors.amberText,
                                modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp),
                            )
                        }
                    }

                    val metaParts = buildList {
                        if (!node.hostname.isNullOrBlank() && !node.hostname.equals(node.label, ignoreCase = true)) {
                            add(node.hostname)
                        }
                        if (!node.tailscaleIp.isNullOrBlank() && !node.tailscaleIp.equals(node.host, ignoreCase = true)) {
                            add("IP: ${node.tailscaleIp}")
                        }
                        if (!node.magicDnsName.isNullOrBlank() && !node.magicDnsName.equals(node.host, ignoreCase = true)) {
                            add(node.magicDnsName)
                        }
                        if (node.hasToken) {
                            add("Token: ${node.tokenMasked}")
                        }
                    }
                    if (metaParts.isNotEmpty()) {
                        Text(
                            text = metaParts.joinToString(" · "),
                            fontSize = 10.5.sp,
                            fontFamily = FontFamily.Monospace,
                            color = colors.textMuted,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }

                    if (!health.error.isNullOrBlank()) {
                        Text(
                            text = health.error,
                            fontSize = 11.sp,
                            color = colors.roseText,
                        )
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (isActive) {
                    Surface(
                        color = colors.emeraldBg,
                        shape = RoundedCornerShape(8.dp),
                        border = BorderStroke(1.dp, colors.emeraldBorder),
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 9.dp, vertical = 5.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Icon(
                                imageVector = Icons.Default.CheckCircle,
                                contentDescription = null,
                                tint = colors.emerald,
                                modifier = Modifier.size(13.dp),
                            )
                            Text(
                                text = "接続中",
                                fontSize = 11.5.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = colors.emeraldText,
                            )
                        }
                    }
                } else {
                    Button(
                        onClick = onConnect,
                        enabled = !isSwitching,
                        shape = RoundedCornerShape(8.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = colors.indigoAction,
                            contentColor = Color.White,
                        ),
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                    ) {
                        if (isSwitching) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(13.dp),
                                strokeWidth = 1.8.dp,
                                color = Color.White,
                            )
                            Spacer(modifier = Modifier.width(5.dp))
                        }
                        Text("接続", fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold)
                    }
                }

                Spacer(modifier = Modifier.weight(1f))

                OutlinedButton(
                    onClick = onCheckHealth,
                    enabled = !isChecking,
                    shape = RoundedCornerShape(8.dp),
                    border = BorderStroke(1.dp, colors.borderStrong),
                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 6.dp),
                ) {
                    if (isChecking) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(13.dp),
                            strokeWidth = 1.8.dp,
                            color = colors.indigo,
                        )
                    } else {
                        Icon(
                            imageVector = Icons.Default.FavoriteBorder,
                            contentDescription = "疎通確認",
                            modifier = Modifier.size(14.dp),
                        )
                    }
                    Spacer(modifier = Modifier.width(4.dp))
                    Text("確認", fontSize = 11.sp)
                }

                IconButton(
                    onClick = onEdit,
                    modifier = Modifier.size(34.dp),
                ) {
                    Icon(
                        imageVector = Icons.Default.Edit,
                        contentDescription = "編集",
                        tint = colors.textSecondary,
                        modifier = Modifier.size(17.dp),
                    )
                }

                IconButton(
                    onClick = onDelete,
                    modifier = Modifier.size(34.dp),
                ) {
                    Icon(
                        imageVector = Icons.Default.DeleteOutline,
                        contentDescription = "削除",
                        tint = colors.rose,
                        modifier = Modifier.size(18.dp),
                    )
                }
            }
        }
    }
}

/**
 * Modal bottom sheet for adding or editing a Tailnet node (URI import, host/port/scheme,
 * Bearer Token, Tailnet boundary opt-in, connection test).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TailnetNodeEditorSheet(
    mode: TailnetEditorMode,
    isTesting: Boolean,
    lastTestResult: ConnectionTestResult?,
    onClearTestResult: () -> Unit,
    onOpenQrScanner: () -> Unit,
    onTestConnection: (url: String, token: String, allowNonTailnet: Boolean) -> Unit,
    onSaveNode: (input: TailnetNodeUpsertInput, activateAfterSave: Boolean) -> TailnetNodeMutationResult,
    onDismiss: () -> Unit,
) {
    val colors = ConductorTheme.colors
    val clipboard = LocalClipboardManager.current
    val editingNode = (mode as? TailnetEditorMode.Edit)?.node
    val isEditing = editingNode != null
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

    var uriDraft by rememberSaveable(editingNode?.id) { mutableStateOf("") }
    var labelDraft by rememberSaveable(editingNode?.id) { mutableStateOf(editingNode?.label.orEmpty()) }
    var schemeDraft by rememberSaveable(editingNode?.id) {
        mutableStateOf(editingNode?.scheme ?: TailnetEndpointScheme.HTTP)
    }
    var hostDraft by rememberSaveable(editingNode?.id) { mutableStateOf(editingNode?.host.orEmpty()) }
    var portDraft by rememberSaveable(editingNode?.id) {
        mutableStateOf((editingNode?.port ?: DEFAULT_TAILNET_PORT).toString())
    }
    var tokenDraft by rememberSaveable(editingNode?.id) { mutableStateOf("") }
    var allowNonTailnetDraft by rememberSaveable(editingNode?.id) {
        mutableStateOf(editingNode?.allowNonTailnet ?: false)
    }
    var showToken by rememberSaveable(editingNode?.id) { mutableStateOf(false) }
    var formError by rememberSaveable(editingNode?.id) { mutableStateOf<String?>(null) }

    LaunchedEffect(editingNode?.id) {
        onClearTestResult()
    }

    val draftHostKind = remember(hostDraft) {
        TailnetEndpointLogic.classifyDraftHostInput(hostDraft)
    }
    val draftOutsideTailnet = draftHostKind != null && !draftHostKind.isWithinTailnetBoundary

    fun importConnectUri(raw: String) {
        uriDraft = raw
        formError = null
        val parsed = ConnectUriParser.parse(raw)
        if (parsed == null) {
            if (raw.isNotBlank()) {
                formError = "有効な conductor://connect または JSON 形式の URI ではありません"
            }
            return
        }
        val uri = runCatching { URI(parsed.serverUrl) }.getOrNull()
        val parsedHost = uri?.host?.trim('[', ']').orEmpty()
        if (uri == null || parsedHost.isEmpty()) {
            formError = "URI 内のサーバー URL を解析できませんでした"
            return
        }
        val parsedScheme = TailnetEndpointScheme.normalize(uri.scheme)
        val parsedPort = if (uri.port > 0) uri.port else if (parsedScheme == TailnetEndpointScheme.HTTPS) 443 else DEFAULT_TAILNET_PORT
        schemeDraft = parsedScheme
        hostDraft = parsedHost
        portDraft = parsedPort.toString()
        tokenDraft = parsed.bearerToken
        if (labelDraft.isBlank()) {
            labelDraft = if (parsedHost.endsWith(".ts.net")) {
                parsedHost.substringBefore('.').ifBlank { parsedHost }
            } else {
                parsedHost
            }
        }
        uriDraft = ""
    }

    fun buildCurrentEndpointUrl(): String {
        val trimmedHost = hostDraft.trim()
        if (trimmedHost.startsWith("http://", ignoreCase = true) ||
            trimmedHost.startsWith("https://", ignoreCase = true)
        ) {
            return trimmedHost
        }
        val parsedPort = portDraft.trim().toIntOrNull() ?: DEFAULT_TAILNET_PORT
        val hostNorm = TailnetEndpointLogic.normalizeHost(trimmedHost) ?: trimmedHost
        return TailnetEndpointLogic.buildBaseUrl(schemeDraft, hostNorm, parsedPort)
    }

    fun submit(activateAfterSave: Boolean) {
        formError = null
        val portNumber = portDraft.trim().toIntOrNull()
        val result = onSaveNode(
            TailnetNodeUpsertInput(
                id = editingNode?.id,
                label = labelDraft.trim().takeIf { it.isNotEmpty() },
                scheme = schemeDraft,
                host = hostDraft.trim(),
                port = portNumber,
                token = tokenDraft.trim().takeIf { it.isNotEmpty() },
                allowNonTailnet = allowNonTailnetDraft,
                tailscaleIp = editingNode?.tailscaleIp,
                magicDnsName = editingNode?.magicDnsName,
                hostname = editingNode?.hostname,
                os = editingNode?.os,
            ),
            activateAfterSave,
        )
        if (!result.ok) {
            formError = result.error ?: "端末の保存に失敗しました"
        } else {
            onDismiss()
        }
    }

    val fieldColors = OutlinedTextFieldDefaults.colors(
        focusedBorderColor = colors.indigo,
        unfocusedBorderColor = colors.border,
        focusedContainerColor = colors.surfaceSecondary,
        unfocusedContainerColor = colors.surfaceSecondary,
        focusedTextColor = colors.textPrimary,
        unfocusedTextColor = colors.textPrimary,
        focusedLabelColor = colors.indigoText,
        unfocusedLabelColor = colors.textMuted,
        cursorColor = colors.indigo,
    )

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = colors.card,
        contentColor = colors.textPrimary,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .imePadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
                .padding(bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(
                    imageVector = if (isEditing) Icons.Default.Edit else Icons.Default.Add,
                    contentDescription = null,
                    tint = colors.indigo,
                    modifier = Modifier.size(18.dp),
                )
                Text(
                    text = if (isEditing) "Tailnet 端末を編集" else "Tailnet 端末を追加",
                    fontSize = 15.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = colors.textPrimary,
                    modifier = Modifier.weight(1f),
                )
                TextButton(onClick = onDismiss) {
                    Text("閉じる", fontSize = 12.sp, color = colors.textMuted)
                }
            }

            if (!isEditing) {
                OutlinedButton(
                    onClick = {
                        onDismiss()
                        onOpenQrScanner()
                    },
                    shape = RoundedCornerShape(10.dp),
                    border = BorderStroke(1.dp, colors.indigoBorder),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Icon(
                        imageVector = Icons.Default.QrCodeScanner,
                        contentDescription = null,
                        tint = colors.indigoText,
                        modifier = Modifier.size(17.dp),
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text("QR コードをスキャンして追加", fontSize = 12.5.sp, color = colors.indigoText)
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    OutlinedTextField(
                        value = uriDraft,
                        onValueChange = { importConnectUri(it) },
                        modifier = Modifier.weight(1f),
                        singleLine = true,
                        shape = RoundedCornerShape(10.dp),
                        colors = fieldColors,
                        label = { Text("接続 URI / JSON を貼付（任意）", fontSize = 11.5.sp) },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Default.Link,
                                contentDescription = null,
                                tint = colors.textMuted,
                                modifier = Modifier.size(16.dp),
                            )
                        },
                    )
                    OutlinedButton(
                        onClick = {
                            val clip = clipboard.getText()?.text.orEmpty()
                            if (clip.isNotBlank()) importConnectUri(clip)
                        },
                        shape = RoundedCornerShape(10.dp),
                        border = BorderStroke(1.dp, colors.borderStrong),
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 14.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Default.ContentPaste,
                            contentDescription = "貼り付け",
                            modifier = Modifier.size(16.dp),
                        )
                    }
                }
            }

            OutlinedTextField(
                value = labelDraft,
                onValueChange = { labelDraft = it },
                modifier = Modifier.fillMaxWidth(),
                singleLine = true,
                shape = RoundedCornerShape(10.dp),
                colors = fieldColors,
                label = { Text("表示ラベル（任意）", fontSize = 12.sp) },
                placeholder = { Text("例: Mac Studio (自宅)", color = colors.textSubtle) },
            )

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    modifier = Modifier.weight(1f),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    TailnetEndpointScheme.entries.forEach { scheme ->
                        val selected = schemeDraft == scheme
                        Surface(
                            color = if (selected) colors.indigoBg else colors.surfaceSecondary,
                            shape = RoundedCornerShape(9.dp),
                            border = BorderStroke(
                                1.dp,
                                if (selected) colors.indigoBorder else colors.border,
                            ),
                            modifier = Modifier
                                .weight(1f)
                                .clip(RoundedCornerShape(9.dp))
                                .clickable {
                                    schemeDraft = scheme
                                    if (scheme == TailnetEndpointScheme.HTTPS && portDraft == "$DEFAULT_TAILNET_PORT") {
                                        portDraft = "443"
                                    } else if (scheme == TailnetEndpointScheme.HTTP && portDraft == "443") {
                                        portDraft = "$DEFAULT_TAILNET_PORT"
                                    }
                                },
                        ) {
                            Box(
                                modifier = Modifier.padding(vertical = 12.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    text = "${scheme.wireValue}://",
                                    fontSize = 12.sp,
                                    fontFamily = FontFamily.Monospace,
                                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                                    color = if (selected) colors.indigoText else colors.textSecondary,
                                )
                            }
                        }
                    }
                }

                OutlinedTextField(
                    value = portDraft,
                    onValueChange = { raw ->
                        portDraft = raw.filter { it.isDigit() }.take(5)
                    },
                    modifier = Modifier.width(108.dp),
                    singleLine = true,
                    shape = RoundedCornerShape(10.dp),
                    colors = fieldColors,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    label = { Text("ポート", fontSize = 12.sp) },
                )
            }

            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        text = "MagicDNS 名 / Tailscale IP",
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.Medium,
                        color = colors.textMuted,
                    )
                    if (draftHostKind != null) {
                        Surface(
                            color = if (draftOutsideTailnet) colors.amberBg else colors.emeraldBg,
                            shape = RoundedCornerShape(6.dp),
                        ) {
                            Text(
                                text = draftHostKind.displayLabel,
                                fontSize = 10.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = if (draftOutsideTailnet) colors.amberText else colors.emeraldText,
                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                            )
                        }
                    }
                }
                OutlinedTextField(
                    value = hostDraft,
                    onValueChange = {
                        hostDraft = it
                        formError = null
                    },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true,
                    shape = RoundedCornerShape(10.dp),
                    colors = fieldColors,
                    placeholder = { Text("mac-studio.tail1234.ts.net または 100.64.0.12", color = colors.textSubtle, fontSize = 12.sp) },
                )
            }

            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                OutlinedTextField(
                    value = tokenDraft,
                    onValueChange = {
                        tokenDraft = it
                        formError = null
                    },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true,
                    shape = RoundedCornerShape(10.dp),
                    colors = fieldColors,
                    label = { Text("Bearer Token", fontSize = 12.sp) },
                    placeholder = {
                        Text(
                            text = if (isEditing) "空欄なら既存トークンを維持" else "Remote Bridge Bearer Token",
                            color = colors.textSubtle,
                            fontSize = 12.sp,
                        )
                    },
                    visualTransformation = if (showToken) {
                        VisualTransformation.None
                    } else {
                        PasswordVisualTransformation()
                    },
                    trailingIcon = {
                        IconButton(onClick = { showToken = !showToken }) {
                            Icon(
                                imageVector = if (showToken) Icons.Default.VisibilityOff else Icons.Default.Visibility,
                                contentDescription = if (showToken) "隠す" else "表示",
                                tint = colors.textMuted,
                            )
                        }
                    },
                )
                if (editingNode != null && editingNode.hasToken) {
                    Text(
                        text = "現在のトークン: ${editingNode.tokenMasked}（空欄のまま保存で維持）",
                        fontSize = 11.sp,
                        fontFamily = FontFamily.Monospace,
                        color = colors.textMuted,
                    )
                }
            }

            if (draftOutsideTailnet) {
                Surface(
                    color = colors.amberBg,
                    shape = RoundedCornerShape(10.dp),
                    border = BorderStroke(1.dp, colors.amberBorder),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Row(
                            verticalAlignment = Alignment.Top,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Icon(
                                imageVector = Icons.Default.Shield,
                                contentDescription = null,
                                tint = colors.amber,
                                modifier = Modifier
                                    .size(16.dp)
                                    .padding(top = 1.dp),
                            )
                            Text(
                                text = "Tailnet 境界外の外部ホストです。意図した接続先である場合のみ許可してください。",
                                fontSize = 11.5.sp,
                                lineHeight = 16.sp,
                                color = colors.amberText,
                            )
                        }
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(6.dp))
                                .clickable { allowNonTailnetDraft = !allowNonTailnetDraft },
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Checkbox(
                                checked = allowNonTailnetDraft,
                                onCheckedChange = { allowNonTailnetDraft = it },
                                colors = CheckboxDefaults.colors(
                                    checkedColor = colors.amber,
                                    uncheckedColor = colors.amberText,
                                ),
                            )
                            Text(
                                text = "外部ホストへの接続を明示的に許可する",
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Medium,
                                color = colors.amberText,
                            )
                        }
                    }
                }
            }

            if (formError != null) {
                Surface(
                    color = colors.roseBg,
                    shape = RoundedCornerShape(10.dp),
                    border = BorderStroke(1.dp, colors.roseBorder),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Default.WarningAmber,
                            contentDescription = null,
                            tint = colors.rose,
                            modifier = Modifier.size(16.dp),
                        )
                        Text(
                            text = formError.orEmpty(),
                            fontSize = 12.sp,
                            color = colors.roseText,
                        )
                    }
                }
            }

            if (lastTestResult != null) {
                Surface(
                    color = if (lastTestResult.ok) colors.emeraldBg else colors.roseBg,
                    shape = RoundedCornerShape(10.dp),
                    border = BorderStroke(
                        1.dp,
                        if (lastTestResult.ok) colors.emeraldBorder else colors.roseBorder,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(
                            imageVector = if (lastTestResult.ok) Icons.Default.CheckCircle else Icons.Default.Error,
                            contentDescription = null,
                            tint = if (lastTestResult.ok) colors.emerald else colors.rose,
                            modifier = Modifier.size(16.dp),
                        )
                        Text(
                            text = lastTestResult.message,
                            fontSize = 12.sp,
                            color = if (lastTestResult.ok) colors.emeraldText else colors.roseText,
                        )
                    }
                }
            }

            val effectiveTokenForTest = tokenDraft.trim().ifEmpty { editingNode?.token.orEmpty() }
            OutlinedButton(
                onClick = {
                    formError = null
                    onTestConnection(buildCurrentEndpointUrl(), effectiveTokenForTest, allowNonTailnetDraft)
                },
                enabled = !isTesting && hostDraft.isNotBlank() && effectiveTokenForTest.isNotBlank(),
                shape = RoundedCornerShape(10.dp),
                border = BorderStroke(1.dp, colors.borderStrong),
                modifier = Modifier.fillMaxWidth(),
            ) {
                if (isTesting) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(15.dp),
                        strokeWidth = 2.dp,
                        color = colors.indigo,
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text("疎通テスト中…", fontSize = 12.5.sp)
                } else {
                    Text("接続テスト", fontSize = 12.5.sp)
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                OutlinedButton(
                    onClick = { submit(activateAfterSave = false) },
                    enabled = hostDraft.isNotBlank(),
                    shape = RoundedCornerShape(10.dp),
                    border = BorderStroke(1.dp, colors.borderStrong),
                    modifier = Modifier.weight(1f),
                ) {
                    Text(if (isEditing) "更新" else "保存のみ", fontSize = 12.5.sp)
                }

                Button(
                    onClick = { submit(activateAfterSave = true) },
                    enabled = hostDraft.isNotBlank(),
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = colors.indigoAction,
                        contentColor = Color.White,
                    ),
                    modifier = Modifier.weight(1f),
                ) {
                    Text(if (isEditing) "更新して接続" else "保存して接続", fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }
}

@Composable
fun TailnetDeleteConfirmDialog(
    node: TailnetNode,
    onConfirmDelete: () -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = ConductorTheme.colors
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = colors.card,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
        title = {
            Text(
                text = "端末を削除しますか？",
                fontSize = 16.sp,
                fontWeight = FontWeight.SemiBold,
            )
        },
        text = {
            Text(
                text = "「${node.label}」(${node.baseUrl}) を登録リストから削除します。",
                fontSize = 13.sp,
                lineHeight = 19.sp,
            )
        },
        confirmButton = {
            Button(
                onClick = {
                    onConfirmDelete()
                    onDismiss()
                },
                colors = ButtonDefaults.buttonColors(
                    containerColor = colors.rose,
                    contentColor = Color.White,
                ),
            ) {
                Text("削除")
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text("キャンセル", color = colors.textMuted)
            }
        },
    )
}
