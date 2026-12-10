// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "ConductorPet",
    platforms: [
        .macOS(.v14)
    ],
    products: [
        .library(
            name: "ConductorPetCore",
            targets: ["ConductorPetCore"]
        ),
        .executable(
            name: "ConductorPetApp",
            targets: ["ConductorPetLauncher"]
        ),
        .executable(
            name: "ConductorPetTestRunner",
            targets: ["ConductorPetTestRunner"]
        )
    ],
    targets: [
        .target(
            name: "ConductorPetCore",
            path: "Sources/ConductorPetCore"
        ),
        .executableTarget(name: "ConductorPetLauncher", dependencies: ["ConductorPetApp"]),
        .target(
            name: "ConductorPetApp",
            dependencies: ["ConductorPetCore"],
            path: "Sources/ConductorPetApp",
            resources: [
                .copy("Resources/Sprites")
            ]
        ),
        .executableTarget(
            name: "ConductorPetTestRunner",
            dependencies: ["ConductorPetCore", "ConductorPetApp"],
            path: "Tests/ConductorPetCoreTests"
        )
    ]
)
