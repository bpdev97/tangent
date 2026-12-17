import AVFoundation
import ExpoModulesCore
import WebRTC

// Preview playback and call routing. A voice preview never activates the microphone.
public final class TangentLiveAudioModule: Module {
  private var owner: String?
  private var engine: AVAudioEngine?
  private var player: AVAudioPlayerNode?

  public func definition() -> ModuleDefinition {
    Name("TangentLiveAudio")
    Function("preferCallSpeaker") {
      // Let WebRTC activate its own session and keep any selected headset route.
      let config = RTCAudioSessionConfiguration.webRTC()
      config.categoryOptions.insert(.defaultToSpeaker)
      RTCAudioSessionConfiguration.setWebRTC(config)
    }

    AsyncFunction("startOutput") { (id: String) in
      self.finish()
      do {
        try self.begin(id)
      } catch {
        self.finish()
        throw error
      }
    }.runOnQueue(.main)

    Function("play") { (id: String, base64: String) in
      DispatchQueue.main.async {
        guard self.owner == id, let data = Data(base64Encoded: base64) else { return }
        self.enqueue(data)
      }
    }
    Function("stop") { (id: String) in
      DispatchQueue.main.async {
        if self.owner == id { self.finish() }
      }
    }
    OnDestroy {
      self.finish()
    }
  }

  private func begin(_ id: String) throws {
    owner = id
    let session = AVAudioSession.sharedInstance()
    try session.setCategory(.playback)
    try session.setActive(true)
    let engine = AVAudioEngine()
    let player = AVAudioPlayerNode()
    engine.attach(player)
    let output = AVAudioFormat(standardFormatWithSampleRate: 24_000, channels: 1)
    engine.connect(player, to: engine.mainMixerNode, format: output)
    self.engine = engine
    self.player = player
    try engine.start()
  }

  private func enqueue(_ data: Data) {
    guard let player, engine?.isRunning == true, !data.isEmpty, data.count.isMultiple(of: 2),
          let format = AVAudioFormat(standardFormatWithSampleRate: 24_000, channels: 1),
          let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(data.count / 2)),
          let samples = buffer.floatChannelData?[0] else { return }
    buffer.frameLength = buffer.frameCapacity
    data.withUnsafeBytes { raw in
      for index in 0..<Int(buffer.frameLength) {
        let value = raw.loadUnaligned(fromByteOffset: index * 2, as: Int16.self)
        samples[index] = Float(value) / 32_768
      }
    }
    player.scheduleBuffer(buffer)
    if !player.isPlaying { player.play() }
  }

  private func finish() {
    guard owner != nil else { return }
    owner = nil
    player?.stop()
    engine?.stop()
    player = nil
    engine = nil
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }
}
