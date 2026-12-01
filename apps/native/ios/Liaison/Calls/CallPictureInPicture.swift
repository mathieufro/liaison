// SPDX-License-Identifier: FSL-1.1-ALv2
import AVKit
import LiaisonCalls
import SwiftUI
import UIKit

/// Picture in Picture while the person leaves the app during a call: the system's video-call
/// PiP window shows the person on the stage (their camera, or their name when it is off).
/// It starts by itself when the app goes to the background with the call screen showing,
/// where the device supports it.
@MainActor
final class CallPictureInPicture: NSObject, AVPictureInPictureControllerDelegate {
    private weak var calls: CallsController?
    private var controller: AVPictureInPictureController?
    private var content: AVPictureInPictureVideoCallViewController?
    private var shownVideo: UIView?

    func attach(calls: CallsController) { self.calls = calls }

    /// The stage's anchor view is in the window: PiP can grow out of it.
    func setSource(_ view: UIView) {
        guard controller == nil, AVPictureInPictureController.isPictureInPictureSupported() else { return }
        let content = AVPictureInPictureVideoCallViewController()
        content.preferredContentSize = CGSize(width: 1080, height: 1920)
        let source = AVPictureInPictureController.ContentSource(activeVideoCallSourceView: view, contentViewController: content)
        let controller = AVPictureInPictureController(contentSource: source)
        controller.canStartPictureInPictureAutomaticallyFromInline = true
        controller.delegate = self
        self.content = content
        self.controller = controller
    }

    /// Who the PiP window shows: the stage's person, else the first other person, else this device.
    static func focus(_ stage: StageLayout, participants: [CallParticipant]) -> CallParticipant? {
        let id = stage.stage?.identity ?? stage.grid.first?.identity
        return participants.first { $0.identity == id } ?? participants.first { !$0.isLocal } ?? participants.first
    }

    /// What the PiP window draws: who, their camera's track (or none), their name. A change
    /// (a new speaker, a camera turned on or off, the person left) refills the window.
    static func focusKey(_ stage: StageLayout, participants: [CallParticipant]) -> String {
        guard let p = focus(stage, participants: participants) else { return "" }
        return "\(p.identity)|\(CallLogic.videoKey(p, screen: false) ?? "-")|\(CallLogic.tileName(p))"
    }

    /// The call changed while PiP shows: refill it when its person or their video changed.
    func refresh() {
        guard controller?.isPictureInPictureActive == true else { return }
        fill()
    }

    nonisolated func pictureInPictureControllerWillStartPictureInPicture(_ pip: AVPictureInPictureController) {
        MainActor.assumeIsolated { fill() }
    }

    nonisolated func pictureInPictureControllerDidStopPictureInPicture(_ pip: AVPictureInPictureController) {
        MainActor.assumeIsolated { clear() }
    }

    private func fill() {
        guard let calls, let content, let call = calls.call,
              let person = Self.focus(calls.stage.layout, participants: call.participants) else { return }
        clear()
        let view: UIView
        if CallLogic.videoKey(person, screen: false) != nil,
           let video = calls.videoView(identity: person.identity, screen: false) {
            view = video
            shownVideo = video
        } else {
            let label = UILabel()
            label.text = CallLogic.tileName(person)
            label.textColor = .white
            label.textAlignment = .center
            label.font = .preferredFont(forTextStyle: .title2)
            label.backgroundColor = UIColor(red: 0x0E / 255, green: 0x10 / 255, blue: 0x14 / 255, alpha: 1)
            view = label
        }
        view.frame = content.view.bounds
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        content.view.addSubview(view)
    }

    private func clear() {
        if let shownVideo { calls?.releaseVideoView(shownVideo) }
        shownVideo = nil
        content?.view.subviews.forEach { $0.removeFromSuperview() }
    }
}

/// The invisible view PiP grows out of, behind the stage.
struct CallPiPAnchor: UIViewRepresentable {
    let pip: CallPictureInPicture

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.isUserInteractionEnabled = false
        DispatchQueue.main.async { pip.setSource(view) }
        return view
    }

    func updateUIView(_ uiView: UIView, context: Context) {}
}
