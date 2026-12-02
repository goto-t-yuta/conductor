package dev.conductor.mobile.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.ContentPaste
import androidx.compose.material.icons.filled.Error
import androidx.compose.material.icons.filled.Hub
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.conductor.mobile.data.ConnectionTestResult
import dev.conductor.mobile.model.AppUpdateState
import dev.conductor.mobile.model.ConnectUriParser
import dev.conductor.mobile.model.ConnectionConfig
import dev.conductor.mobile.model.TailnetEndpointLogic
import dev.conductor.mobile.model.TailnetNode
import dev.conductor.mobile.model.TailnetNodeHealth
import dev.conductor.mobile.model.TailnetNodeHealthState
import dev.conductor.mobile.model.ThemeMode
import dev.conductor.mobile.ui.components.AppUpdateCard
import dev.conductor.mobile.ui.components.ConductorCard
import dev.conductor.mobile.ui.components.TailnetNodeCard
import dev.conductor.mobile.ui.components.ThemeModeSelector
import dev.conductor.mobile.ui.theme.ConductorTheme

@Composable
fun SetupScreen(
    initialConfig: ConnectionConfig,
    savedNodes: List<TailnetNode>,
    nodeHealthById: Map<String, TailnetNodeHealth>,
    isCheckingAllNodes: Boolean,
    switchingNodeId: String?,
    pendingDeepLink: ConnectionConfig?,
    themeMode: ThemeMode,
    isTesting: Boolean,
    lastTestResult: ConnectionTestResult?,
    appUpdate: AppUpdateState,
    onSelectThemeMode: (ThemeMode) -> Unit,
    onCheckForUpdates: () -> Unit,
    onDownloadAndInstallUpdate: () -> Unit,
    onCancelUpdateDownload: () -> Unit,
    onInstallDownloadedApk: () -> Unit,
    onOpenUnknownSourcesSettings: () -> Unit,
    onOpenReleasePage: (String?) -> Unit,
    onConsumeDeepLink: () -> Unit,
    onOpenQrScanner: () -> Unit,
    onSelectSavedNode: (String) -> Unit,
    onCheckNodeHealth: (String) -> Unit,
    onCheckAllNodesHealth: () -> Unit,
    onOpenEditNode: (TailnetNode) -> Unit,
    onRequestDeleteNode: (TailnetNode) -> Unit,
    onTestConnection: (url: String, token: String, allowNonTailnet: Boolean) -> Unit,
    onSaveAndConnect: (url: String, token: String, label: String, allowNonTailnet: Boolean) -> Unit,
) {
    val colors = ConductorTheme.colors
    val clipboard = LocalClipboardManager.current
    var uriDraft by rememberSaveable { mutableStateOf("") }
    var nodeLabel by rememberSaveable { mutableStateOf("") }
    var serverUrl by rememberSaveable { mutableStateOf(initialConfig.serverUrl) }
    var bearerToken by rememberSaveable { mutableStateOf(initialConfig.bearerToken) }
    var allowNonTailnet by rememberSaveable { mutableStateOf(false) }
    var showToken by rememberSaveable { mutableStateOf(false) }
    var parseFeedback by rememberSaveable { mutableStateOf<String?>(null) }

    val draftHostKind = remember(serverUrl) {
        TailnetEndpointLogic.classifyDraftHostInput(serverUrl)
    }
    val draftOutsideTailnet = draftHostKind != null && !draftHostKind.isWithinTailnetBoundary

    LaunchedEffect(pendingDeepLink) {
        if (pendingDeepLink != null) {
            serverUrl = pendingDeepLink.serverUrl
            bearerToken = pendingDeepLink.bearerToken
            parseFeedback = "ディープリンクから接続情報を読み込みました"
            onConsumeDeepLink()
        }
    }

    fun applyConnectUri(raw: String) {
        uriDraft = raw
        val parsed = ConnectUriParser.parse(raw)
        if (parsed != null) {
            serverUrl = parsed.serverUrl
            bearerToken = parsed.bearerToken
            parseFeedback = "URI を解析しました (${parsed.serverUrl})"
        } else if (raw.isNotBlank()) {
            parseFeedback = "有効な conductor://connect?url=...&token=... 形式ではありません"
        } else {
            parseFeedback = null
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

    Surface(
        modifier = Modifier.fillMaxSize(),
        color = colors.canvas,
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .imePadding()
                .padding(horizontal = 20.dp, vertical = 24.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            // Brand header matching desktop Conductor's refined identity
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(44.dp)
                        .clip(RoundedCornerShape(13.dp))
                        .background(colors.indigoBg)
                        .border(1.dp, colors.indigoBorder, RoundedCornerShape(13.dp)),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        imageVector = Icons.Default.AutoAwesome,
                        contentDescription = null,
                        tint = colors.indigo,
                        modifier = Modifier.size(22.dp),
                    )
                }
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "Conductor",
                        fontSize = 22.sp,
                        fontWeight = FontWeight.SemiBold,
                        letterSpacing = (-0.3).sp,
                        color = colors.textPrimary,
                    )
                    Text(
                        text = "Tailnet Multi-Device Companion",
                        fontSize = 12.sp,
                        color = colors.textMuted,
                    )
                }
            }

            // Saved Tailnet Nodes (shown when nodes are already registered, e.g. after Disconnect)
            if (savedNodes.isNotEmpty()) {
                val onlineCount = savedNodes.count { nodeHealthById[it.id]?.state == TailnetNodeHealthState.ONLINE }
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
                                    text = "保存済みの Tailnet 端末",
                                    fontSize = 13.5.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = colors.textPrimary,
                                )
                                Text(
                                    text = "$onlineCount/${savedNodes.size} 台オンライン",
                                    fontSize = 11.sp,
                                    color = colors.textMuted,
                                )
                            }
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

                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            savedNodes.forEach { node ->
                                TailnetNodeCard(
                                    node = node,
                                    health = nodeHealthById[node.id] ?: TailnetNodeHealth(),
                                    isActive = false,
                                    isSwitching = switchingNodeId == node.id,
                                    onConnect = { onSelectSavedNode(node.id) },
                                    onCheckHealth = { onCheckNodeHealth(node.id) },
                                    onEdit = { onOpenEditNode(node) },
                                    onDelete = { onRequestDeleteNode(node) },
                                )
                            }
                        }
                    }
                }
            }

            // Compact theme toggle right on pairing screen
            ThemeModeSelector(
                selectedMode = themeMode,
                onSelectMode = onSelectThemeMode,
            )

            // Primary QR Code Scan Card (desktop indigo accent tint + 1dp border)
            ConductorCard(
                containerColor = colors.indigoBg,
                borderColor = colors.indigoBorder,
                cornerRadius = 14.dp,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text(
                        text = "QRコードで端末を追加・接続",
                        fontSize = 13.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = colors.textPrimary,
                    )
                    Text(
                        text = "デスクトップの「設定 → リモートアクセス」の Step 2 QR を読み取ると自動登録して接続します。",
                        fontSize = 12.sp,
                        lineHeight = 18.sp,
                        color = colors.textSecondary,
                    )
                    Button(
                        onClick = onOpenQrScanner,
                        shape = RoundedCornerShape(10.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = colors.indigoAction,
                            contentColor = Color.White,
                        ),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Icon(
                            imageVector = Icons.Default.QrCodeScanner,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        Text("QRコードをスキャンしてリンク", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }

            // One-paste URI Card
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
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = "一括貼り付け (URI)",
                            fontSize = 13.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = colors.textPrimary,
                        )
                        OutlinedButton(
                            onClick = {
                                val text = clipboard.getText()?.text.orEmpty()
                                if (text.isNotBlank()) {
                                    applyConnectUri(text)
                                }
                            },
                            shape = RoundedCornerShape(8.dp),
                            border = BorderStroke(1.dp, colors.borderStrong),
                        ) {
                            Icon(
                                imageVector = Icons.Default.ContentPaste,
                                contentDescription = null,
                                modifier = Modifier.size(14.dp),
                            )
                            Spacer(modifier = Modifier.width(5.dp))
                            Text("貼り付け", fontSize = 11.5.sp)
                        }
                    }

                    OutlinedTextField(
                        value = uriDraft,
                        onValueChange = { applyConnectUri(it) },
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true,
                        shape = RoundedCornerShape(10.dp),
                        colors = fieldColors,
                        label = { Text("conductor://connect?url=...&token=...", fontSize = 12.sp) },
                        leadingIcon = {
                            Icon(
                                Icons.Default.Link,
                                contentDescription = null,
                                tint = colors.textMuted,
                            )
                        },
                    )

                    if (parseFeedback != null) {
                        Text(
                            text = parseFeedback.orEmpty(),
                            fontSize = 12.sp,
                            color = colors.indigoText,
                        )
                    }
                }
            }

            // Manual Fields Card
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
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = "手動で端末を追加して接続",
                            fontSize = 13.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = colors.textPrimary,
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
                        value = nodeLabel,
                        onValueChange = { nodeLabel = it },
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true,
                        shape = RoundedCornerShape(10.dp),
                        colors = fieldColors,
                        label = { Text("表示ラベル（任意）", fontSize = 12.sp) },
                        placeholder = { Text("例: Mac Studio (自宅)", color = colors.textSubtle) },
                    )

                    OutlinedTextField(
                        value = serverUrl,
                        onValueChange = { serverUrl = it },
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true,
                        shape = RoundedCornerShape(10.dp),
                        colors = fieldColors,
                        label = { Text("Tailscale URL / MagicDNS / IP", fontSize = 12.sp) },
                        placeholder = { Text("http://100.x.x.x:4789 または mac.tail.ts.net", color = colors.textSubtle) },
                    )

                    OutlinedTextField(
                        value = bearerToken,
                        onValueChange = { bearerToken = it },
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true,
                        shape = RoundedCornerShape(10.dp),
                        colors = fieldColors,
                        label = { Text("Bearer Token", fontSize = 12.sp) },
                        visualTransformation = if (showToken) {
                            VisualTransformation.None
                        } else {
                            PasswordVisualTransformation()
                        },
                        trailingIcon = {
                            IconButton(onClick = { showToken = !showToken }) {
                                Icon(
                                    imageVector = if (showToken) {
                                        Icons.Default.VisibilityOff
                                    } else {
                                        Icons.Default.Visibility
                                    },
                                    contentDescription = if (showToken) "隠す" else "表示",
                                    tint = colors.textMuted,
                                )
                            }
                        },
                    )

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
                                        modifier = Modifier.size(16.dp),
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
                                        .clickable { allowNonTailnet = !allowNonTailnet },
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Checkbox(
                                        checked = allowNonTailnet,
                                        onCheckedChange = { allowNonTailnet = it },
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
                                    imageVector = if (lastTestResult.ok) {
                                        Icons.Default.CheckCircle
                                    } else {
                                        Icons.Default.Error
                                    },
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

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        OutlinedButton(
                            onClick = { onTestConnection(serverUrl, bearerToken, allowNonTailnet) },
                            enabled = !isTesting && serverUrl.isNotBlank() && bearerToken.isNotBlank(),
                            shape = RoundedCornerShape(10.dp),
                            border = BorderStroke(1.dp, colors.borderStrong),
                            modifier = Modifier.weight(1f),
                        ) {
                            if (isTesting) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(15.dp),
                                    strokeWidth = 2.dp,
                                    color = colors.indigo,
                                )
                            } else {
                                Text("接続テスト", fontSize = 12.5.sp)
                            }
                        }

                        Button(
                            onClick = { onSaveAndConnect(serverUrl, bearerToken, nodeLabel, allowNonTailnet) },
                            enabled = serverUrl.isNotBlank() && bearerToken.isNotBlank(),
                            shape = RoundedCornerShape(10.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = colors.indigoAction,
                                contentColor = Color.White,
                            ),
                            modifier = Modifier.weight(1f),
                        ) {
                            Text("保存して接続", fontSize = 12.5.sp)
                        }
                    }
                }
            }

            AppUpdateCard(
                appUpdate = appUpdate,
                onCheckForUpdates = onCheckForUpdates,
                onDownloadAndInstall = onDownloadAndInstallUpdate,
                onCancelDownload = onCancelUpdateDownload,
                onInstallDownloaded = onInstallDownloadedApk,
                onOpenUnknownSourcesSettings = onOpenUnknownSourcesSettings,
                onOpenReleasePage = onOpenReleasePage,
            )

            Spacer(modifier = Modifier.height(8.dp))
        }
    }
}
