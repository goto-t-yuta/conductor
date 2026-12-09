import AppKit
import ConductorPetCore
import SwiftUI
import UniformTypeIdentifiers

@MainActor
public final class RoomCustomizerWindowController: NSObject, NSWindowDelegate {
    private weak var petController: PetController?
    private var window: NSWindow?

    public init(petController: PetController) {
        self.petController = petController
        super.init()
    }

    public func showWindow() {
        guard let petController else { return }
        if let existing = window {
            existing.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
            return
        }

        let hosting = NSHostingController(rootView: RoomCustomizerView(controller: petController))
        let win = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 472, height: 540),
            styleMask: [.titled, .closable, .miniaturizable],
            backing: .buffered,
            defer: false
        )
        win.title = "お部屋をカスタマイズ — Conductor Pet"
        win.isReleasedWhenClosed = false
        win.level = .floating
        win.delegate = self
        win.contentViewController = hosting
        win.center()
        win.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        self.window = win
    }

    public func windowWillClose(_ notification: Notification) {
        // Keep instance cached or release cleanly
    }
}

public struct RoomCustomizerView: View {
    @ObservedObject var controller: PetController
    @State private var promptInput: String = ""
    @State private var lastAppliedSummary: String?
    @State private var showAdvancedJSON: Bool = false
    @State private var jsonDraft: String = ""
    @State private var jsonErrorText: String?

    public init(controller: PetController) {
        self.controller = controller
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            roomLivePreviewCard
            promptInputSection
            presetChipsSection
            Divider()
            quickControlsSection
            advancedAssetsAndJSONSection
        }
        .padding(16)
        .frame(width: 472)
        .onAppear {
            promptInput = controller.roomConfig.lastPrompt ?? ""
            syncJSONDraftFromConfig()
        }
        .onChange(of: controller.roomConfig) { _, _ in
            syncJSONDraftFromConfig()
        }
    }

    private var roomLivePreviewCard: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Label(controller.roomConfig.theme.labelJA, systemImage: "house.fill")
                    .font(.system(size: 13, weight: .bold))
                Spacer()
                HStack(spacing: 5) {
                    tagBadge(controller.roomConfig.timeOfDay.labelJA, color: .indigo)
                    if controller.roomConfig.weather != .clear {
                        tagBadge(controller.roomConfig.weather.labelJA, color: .cyan)
                    }
                    tagBadge(controller.roomConfig.lighting.labelJA, color: .orange)
                    if controller.roomConfig.furniture.hasCat {
                        tagBadge("🐱 猫", color: .pink)
                    }
                }
            }

            ZStack {
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(
                        LinearGradient(
                            colors: [
                                Color(red: 0.14, green: 0.16, blue: 0.27),
                                Color(red: 0.24, green: 0.21, blue: 0.36)
                            ],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        )
                    )

                if let cg = PixelRoomRenderer.shared.renderRoomCGImage(
                    config: controller.roomConfig,
                    date: Date(),
                    isWorkingActive: controller.currentAnimation == .working,
                    ambientTick: controller.roomAmbientTick
                ) {
                    let nsImg = SpriteBank.makeNearestNeighborNSImage(from: cg, scale: 2)
                    Image(nsImage: nsImg)
                        .interpolation(.none)
                        .resizable()
                        .aspectRatio(contentMode: .fit)
                        .frame(height: 176)
                        .padding(.vertical, 6)
                }
            }
            .frame(maxWidth: .infinity)
            .frame(height: 188)
        }
    }

    private var promptInputSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("プロンプトでお部屋を模様替え")
                .font(.system(size: 12, weight: .bold))

            HStack(spacing: 8) {
                TextField("例: 夜のサイバーパンクな書斎、猫とデュアルモニター", text: $promptInput)
                    .textFieldStyle(.roundedBorder)
                    .font(.system(size: 12.5))
                    .onSubmit {
                        applyCurrentPrompt()
                    }

                Button("反映") {
                    applyCurrentPrompt()
                }
                .buttonStyle(.borderedProminent)
                .tint(.indigo)
                .disabled(promptInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }

            if let summary = lastAppliedSummary {
                Text("✓ \(summary)")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(.teal)
                    .lineLimit(2)
            }
        }
    }

    private var presetChipsSection: some View {
        let columns = [
            GridItem(.flexible(), spacing: 6),
            GridItem(.flexible(), spacing: 6),
            GridItem(.flexible(), spacing: 6)
        ]
        return LazyVGrid(columns: columns, spacing: 6) {
            ForEach(RoomPromptParser.sampleSuggestions) { item in
                Button {
                    promptInput = item.prompt
                    let res = controller.applyRoomPrompt(item.prompt)
                    lastAppliedSummary = res.summaryJA
                } label: {
                    Text(item.title)
                        .font(.system(size: 11, weight: .medium))
                        .lineLimit(1)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 4)
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
            }
        }
    }

    private var quickControlsSection: some View {
        HStack(spacing: 8) {
            Picker("表示", selection: Binding(
                get: { controller.displayMode },
                set: { controller.setDisplayMode($0) }
            )) {
                Text("フル壁紙").tag(PetDisplayMode.fullWallpaperRoom)
                Text("箱庭ルーム").tag(PetDisplayMode.gadgetRoom)
                Text("前面").tag(PetDisplayMode.floating)
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .font(.system(size: 11.5))

            Button("初期部屋にリセット") {
                promptInput = ""
                controller.resetRoomToDefault()
                lastAppliedSummary = "初期のお部屋にリセットしました"
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
        }
    }

    private var advancedAssetsAndJSONSection: some View {
        DisclosureGroup(isExpanded: $showAdvancedJSON) {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    Button("背景PNGを選択…") {
                        chooseCustomBackgroundPNG()
                    }
                    .controlSize(.small)

                    if controller.roomConfig.customBackgroundImagePath != nil {
                        Button("背景PNGを解除") {
                            controller.setCustomRoomBackgroundImage(path: nil)
                            lastAppliedSummary = "カスタム背景PNGを解除しました"
                        }
                        .controlSize(.small)
                    }

                    Spacer()

                    Button("JSON読込…") {
                        importExternalRoomJSON()
                    }
                    .controlSize(.small)
                }

                TextEditor(text: $jsonDraft)
                    .font(.system(size: 11, design: .monospaced))
                    .frame(height: 120)
                    .overlay(
                        RoundedRectangle(cornerRadius: 6)
                            .stroke(Color.primary.opacity(0.15), lineWidth: 1)
                    )

                HStack {
                    Text(controller.roomConfigStore.configFileURL.path)
                        .font(.system(size: 10, design: .monospaced))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)

                    Spacer()

                    Button("JSONを直接適用") {
                        do {
                            try controller.applyRawRoomConfigJSON(jsonDraft)
                            jsonErrorText = nil
                            lastAppliedSummary = "room_config.json を直接更新しました"
                        } catch {
                            jsonErrorText = error.localizedDescription
                        }
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                }

                if let err = jsonErrorText {
                    Text(err)
                        .font(.system(size: 10.5))
                        .foregroundStyle(.red)
                }
            }
            .padding(.top, 6)
        } label: {
            Text("カスタム背景PNG / room_config.json 直接編集")
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundStyle(.secondary)
        }
    }

    private func tagBadge(_ text: String, color: Color) -> some View {
        Text(text)
            .font(.system(size: 10, weight: .bold))
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(Capsule().fill(color.opacity(0.16)))
            .foregroundStyle(color)
    }

    private func applyCurrentPrompt() {
        let trimmed = promptInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let result = controller.applyRoomPrompt(trimmed)
        lastAppliedSummary = result.summaryJA
        jsonErrorText = nil
    }

    private func syncJSONDraftFromConfig() {
        if let data = try? RoomConfigStore.encodeJSON(controller.roomConfig),
           let str = String(data: data, encoding: .utf8) {
            jsonDraft = str
        }
    }

    private func chooseCustomBackgroundPNG() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.png, .image]
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        panel.prompt = "背景に設定"
        if panel.runModal() == .OK, let url = panel.url {
            controller.setCustomRoomBackgroundImage(path: url.path)
            lastAppliedSummary = "カスタム背景画像を適用: \(url.lastPathComponent)"
        }
    }

    private func importExternalRoomJSON() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.json]
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        panel.prompt = "JSONを読み込む"
        if panel.runModal() == .OK, let url = panel.url {
            do {
                try controller.importRoomConfigJSON(from: url)
                jsonErrorText = nil
                lastAppliedSummary = "JSONを読み込みました: \(url.lastPathComponent)"
            } catch {
                jsonErrorText = error.localizedDescription
            }
        }
    }
}
