import AppKit
import ConductorPetCore
import SwiftUI

public struct SummaryPopoverView: View {
    @ObservedObject var controller: PetController

    private static let timeFormatter: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "HH:mm:ss"
        return f
    }()

    public init(controller: PetController) {
        self.controller = controller
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            headerSection
            kpiBarSection
            Divider()
            contentScrollSection
            Divider()
            footerSection
        }
        .padding(14)
        .frame(width: 364)
    }

    private var headerSection: some View {
        HStack(spacing: 10) {
            let _ = controller.spriteRevision
            if let avatar = SpriteBank.shared.avatarNSImage {
                Image(nsImage: avatar)
                    .interpolation(.none)
                    .resizable()
                    .frame(width: 38, height: 38)
                    .background(
                        RoundedRectangle(cornerRadius: 9, style: .continuous)
                            .fill(Color.primary.opacity(0.06))
                    )
            }

            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 5) {
                    Text(controller.characterConfig.name)
                        .font(.system(size: 13.5, weight: .bold))
                        .lineLimit(1)
                    statePill(controller.currentAnimation)
                    if controller.isInMenuBar {
                        Text("メニューバー滞在中")
                            .font(.system(size: 9.5, weight: .bold))
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1.5)
                            .background(Capsule().fill(Color.orange.opacity(0.18)))
                            .foregroundStyle(.orange)
                    }
                }
                Text("\(controller.roomConfig.theme.labelJA) ・ 更新 \(Self.timeFormatter.string(from: controller.snapshot.fetchedAt))")
                    .font(.system(size: 10, weight: .medium))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }

            Spacer()

            Button {
                controller.reloadConductorNow(showFeedback: false)
            } label: {
                Image(systemName: "arrow.clockwise")
                    .font(.system(size: 12, weight: .semibold))
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
            .help("Conductor状態を再読み込み")
        }
    }

    private var kpiBarSection: some View {
        HStack(spacing: 6) {
            metricBadge(
                label: "実行中",
                count: controller.snapshot.runningTasks.count,
                tint: .cyan
            )
            metricBadge(
                label: "要確認",
                count: controller.snapshot.attentionTaskCount,
                tint: controller.snapshot.needsInputTasks.isEmpty && controller.snapshot.failedTasks.isEmpty ? .pink : .red
            )
            metricBadge(
                label: "Inbox",
                count: controller.snapshot.openInboxItems.count,
                tint: .indigo
            )
        }
    }

    @ViewBuilder
    private var contentScrollSection: some View {
        let snap = controller.snapshot
        if !snap.isDataAvailable, let err = snap.loadErrorMessage {
            Label(err, systemImage: "exclamationmark.triangle.fill")
                .font(.system(size: 11.5))
                .foregroundStyle(.orange)
                .padding(.vertical, 12)
        } else if snap.isAllQuiet {
            HStack(spacing: 8) {
                Image(systemName: "sparkles")
                    .foregroundStyle(.teal)
                Text("実行中・未対応のタスクや Inbox はありません")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .center)
            .padding(.vertical, 26)
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if !snap.runningTasks.isEmpty {
                        sectionHeader(title: "実行中タスク", count: snap.runningTasks.count, color: .cyan)
                        VStack(spacing: 5) {
                            ForEach(snap.runningTasks.prefix(5)) { task in
                                taskRow(task: task, accent: .cyan)
                            }
                            overflowNote(total: snap.runningTasks.count, limit: 5)
                        }
                    }

                    if !snap.attentionTasks.isEmpty {
                        sectionHeader(title: "確認・入力待ち", count: snap.attentionTasks.count, color: .pink)
                        VStack(spacing: 5) {
                            ForEach(snap.attentionTasks.prefix(6)) { task in
                                taskRow(task: task, accent: taskColor(task.status))
                            }
                            overflowNote(total: snap.attentionTasks.count, limit: 6)
                        }
                    }

                    if !snap.openInboxItems.isEmpty {
                        sectionHeader(title: "未処理 Inbox", count: snap.openInboxItems.count, color: .indigo)
                        VStack(spacing: 5) {
                            ForEach(snap.openInboxItems.prefix(6)) { item in
                                inboxRow(item: item)
                            }
                            overflowNote(total: snap.openInboxItems.count, limit: 6)
                        }
                    }
                }
                .padding(.trailing, 2)
            }
            .frame(maxHeight: 268)
        }
    }

    private var footerSection: some View {
        HStack(spacing: 5) {
            Button {
                controller.cycleDisplayMode()
            } label: {
                Label(
                    controller.displayMode.shortLabelJA,
                    systemImage: controller.displayMode == .fullWallpaperRoom
                        ? "sparkles.tv"
                        : (controller.displayMode == .gadgetRoom ? "desktopcomputer" : "pip.enter")
                )
                .font(.system(size: 10.5, weight: .semibold))
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
            .help("表示モード切替（フル壁紙ルーム / ガジェット箱庭 / 前面）")

            Button {
                controller.closePopover()
                controller.openRoomCustomizer()
            } label: {
                Label("部屋", systemImage: "paintbrush.pointed")
                    .font(.system(size: 10.5, weight: .semibold))
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
            .help("プロンプトでお部屋をカスタマイズ")

            Button {
                controller.cyclePetScale()
            } label: {
                Text(controller.petScale.shortLabel)
                    .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
            .help("表示サイズを切り替え")

            Spacer()

            Button {
                controller.activateConductorApp()
            } label: {
                Label("Conductor を表示", systemImage: "macwindow.on.rectangle")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 4.5)
                    .background(
                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                            .fill(Color.indigo)
                    )
            }
            .buttonStyle(.plain)
        }
    }

    // MARK: - Subviews

    private func statePill(_ state: PetAnimationState) -> some View {
        let color: Color = {
            switch state {
            case .working: return .cyan
            case .notify: return .pink
            case .walk: return .teal
            case .idle: return .purple
            case .sleep: return .indigo
            case .pickedUp: return .orange
            case .falling: return .mint
            case .landing: return .green
            }
        }()
        return Text(state.labelJA)
            .font(.system(size: 10, weight: .bold))
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(Capsule().fill(color.opacity(0.18)))
            .foregroundStyle(color)
    }

    private func metricBadge(label: String, count: Int, tint: Color) -> some View {
        HStack(spacing: 5) {
            Text(label)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(.secondary)
            Spacer(minLength: 2)
            Text("\(count)")
                .font(.system(size: 12.5, weight: .bold, design: .rounded))
                .foregroundStyle(count > 0 ? tint : .secondary)
        }
        .padding(.horizontal, 9)
        .padding(.vertical, 5)
        .frame(maxWidth: .infinity)
        .background(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(count > 0 ? tint.opacity(0.11) : Color.primary.opacity(0.04))
        )
    }

    private func sectionHeader(title: String, count: Int, color: Color) -> some View {
        HStack(spacing: 5) {
            Circle()
                .fill(color)
                .frame(width: 6, height: 6)
            Text(title)
                .font(.system(size: 11, weight: .bold))
                .foregroundStyle(.secondary)
            Text("\(count)")
                .font(.system(size: 10.5, weight: .semibold, design: .rounded))
                .foregroundStyle(.secondary)
            Spacer()
        }
    }

    private func taskRow(task: ConductorTaskSummary, accent: Color) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 5) {
                Text(task.displayTag)
                    .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                    .foregroundStyle(accent)

                if task.status != .running {
                    Text(task.status.labelJA)
                        .font(.system(size: 9.5, weight: .bold))
                        .padding(.horizontal, 4.5)
                        .padding(.vertical, 1)
                        .background(Capsule().fill(accent.opacity(0.16)))
                        .foregroundStyle(accent)
                }

                if let proj = task.projectName, !proj.isEmpty {
                    Text(proj)
                        .font(.system(size: 10, weight: .medium))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }

                Spacer()
            }

            Text(task.title)
                .font(.system(size: 11.5, weight: .medium))
                .lineLimit(1)

            if let detail = task.pendingActionSummary ?? (task.status == .running ? task.currentStep : nil),
               !detail.isEmpty {
                Text(detail)
                    .font(.system(size: 10, weight: .regular))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 7, style: .continuous)
                .fill(Color.primary.opacity(0.045))
        )
    }

    private func inboxRow(item: ConductorInboxItemSummary) -> some View {
        let pColor: Color = {
            switch item.priority {
            case .high: return .red
            case .medium: return .indigo
            case .low, .other: return .secondary
            }
        }()

        return HStack(alignment: .top, spacing: 6) {
            Text(item.priority.labelJA)
                .font(.system(size: 9.5, weight: .bold))
                .padding(.horizontal, 4.5)
                .padding(.vertical, 1.5)
                .background(Capsule().fill(pColor.opacity(0.16)))
                .foregroundStyle(pColor)

            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    Text(item.source)
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(.secondary)
                    if let sender = item.sender, !sender.isEmpty {
                        Text("・\(sender)")
                            .font(.system(size: 10))
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                    Spacer()
                }
                Text(item.title)
                    .font(.system(size: 11.5, weight: .medium))
                    .lineLimit(1)
            }

            if let rawURL = item.sourceUrl, !rawURL.isEmpty {
                Button {
                    controller.openExternalURL(rawURL)
                } label: {
                    Image(systemName: "arrow.up.right.square")
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                }
                .buttonStyle(.plain)
                .help("元のリンクを開く")
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 7, style: .continuous)
                .fill(Color.primary.opacity(0.045))
        )
    }

    @ViewBuilder
    private func overflowNote(total: Int, limit: Int) -> some View {
        if total > limit {
            Text("他 \(total - limit) 件")
                .font(.system(size: 10.5, weight: .medium))
                .foregroundStyle(.secondary)
                .padding(.leading, 4)
        }
    }

    private func taskColor(_ status: ConductorTaskStatus) -> Color {
        switch status {
        case .needsInput, .failed:
            return .red
        case .needsReview:
            return .pink
        case .running:
            return .cyan
        default:
            return .secondary
        }
    }
}
