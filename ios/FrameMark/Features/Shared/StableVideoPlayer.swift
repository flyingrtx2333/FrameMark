import AVKit
import SwiftUI

/// The player survives SwiftUI body updates. Offscreen pages do not keep a decoder alive.
struct StableVideoPlayer: UIViewControllerRepresentable {
    let url: URL
    let isActive: Bool
    @Environment(\.scenePhase) private var scenePhase

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIViewController(context: Context) -> AVPlayerViewController {
        let controller = AVPlayerViewController()
        controller.player = context.coordinator.player
        return controller
    }

    func updateUIViewController(_ controller: AVPlayerViewController, context: Context) {
        let coordinator = context.coordinator
        if isActive && scenePhase == .active {
            if coordinator.url != url {
                coordinator.url = url
                coordinator.position = .zero
                coordinator.player.replaceCurrentItem(with: nil)
            }
            if coordinator.player.currentItem == nil {
                coordinator.player.replaceCurrentItem(with: AVPlayerItem(url: url))
                if coordinator.position.seconds > 0 { coordinator.player.seek(to: coordinator.position) }
            }
        } else {
            coordinator.releaseItem()
        }
        controller.player = coordinator.player
    }

    static func dismantleUIViewController(_ controller: AVPlayerViewController, coordinator: Coordinator) {
        coordinator.releaseItem()
        controller.player = nil
    }

    final class Coordinator {
        let player = AVPlayer()
        var url: URL?
        var position: CMTime = .zero

        func releaseItem() {
            if player.currentItem != nil { position = player.currentTime() }
            player.pause()
            player.replaceCurrentItem(with: nil)
        }
    }
}
