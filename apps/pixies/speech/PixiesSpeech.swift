// pixies-speech: macOS SFSpeechRecognizer CLI for the Pixies shell.
//
// Subcommands:
//   probe                  Print a read-only TCC authorization report as one
//                          JSON line, then exit. Prompts nothing.
//   listen [--locale tag]  Stream recognition as NDJSON on stdout:
//                          {"type":"ready","duplex":bool} {"type":"vad","speech":bool}
//                          {"type":"partial","text":..} {"type":"final","text":..}
//                          {"type":"warning","message":..} {"type":"error","message":..}
//                          Reads NDJSON control lines on stdin:
//                          {"type":"speak","id":..,"text":..,"locale":..}
//                          {"type":"speak-wav","id":..,"path":..}
//                          {"type":"cancel-speech"}
//                          {"type":"stop-listening"} stops capture and exits
//                          once a playback already in flight has finished.
//                          and answers each with {"type":"playback","id":..,
//                          "state":"speaking"|"done"|"cancelled"} or
//                          {"type":"playback-error","id":..,"message":..}.
//                          Stop on stdin EOF or SIGTERM/SIGINT.
//   speak <text> [--locale tag]
//                          Speak one reply through AVSpeechSynthesizer and
//                          stream {"type":"speaking"} {"type":"done"} (or
//                          {"type":"error","message":..}). SIGTERM cancels.
//
// Echo note: the listen engine enables voice processing and renders playback
// itself, so what this process plays is cancelled from the microphone signal.
// That is what lets the VAD see silence while a reply plays and a spoken
// interruption open its own round; without it both voices land in one
// transcript. Playback only works while voice processing is available, which
// `ready` reports as `duplex`.
//
// VAD note: capture is gated by an energy voice-activity detector (see
// EnergyVad). Audio is only handed to the recognizer while speech is detected,
// and a sustained silence ends the round so a final result arrives. This
// replaces the previous "end the request 1.5s after the last partial" timer.
//
// TCC note: build:speech embeds speech/Info.plist into this binary and ad-hoc
// signs it, and the dev launcher starts the Electron shell through
// LaunchServices so privacy prompts belong to a Pixies bundle that declares
// both usage strings. A bare CLI spawned from an IDE inherits that IDE as its
// responsible process and macOS aborts the first authorization request.

import AVFoundation
import Foundation
import Speech

private let outQueue = DispatchQueue(label: "pixies-speech.out")

func emit(_ payload: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: payload),
        var line = String(data: data, encoding: .utf8) else { return }
  line += "\n"
  outQueue.sync {
    FileHandle.standardOutput.write(Data(line.utf8))
  }
}

func emitError(_ message: String) -> Never {
  emit(["type": "error", "message": message])
  exit(1)
}

func probe() -> Never {
  let speechStatus: String
  switch SFSpeechRecognizer.authorizationStatus() {
  case .authorized: speechStatus = "authorized"
  case .denied: speechStatus = "denied"
  case .restricted: speechStatus = "restricted"
  case .notDetermined: speechStatus = "notDetermined"
  @unknown default: speechStatus = "unknown"
  }
  let micStatus: String
  switch AVCaptureDevice.authorizationStatus(for: .audio) {
  case .authorized: micStatus = "authorized"
  case .denied: micStatus = "denied"
  case .restricted: micStatus = "restricted"
  case .notDetermined: micStatus = "notDetermined"
  @unknown default: micStatus = "unknown"
  }
  emit(["type": "probe", "status": speechStatus, "microphone": micStatus])
  exit(0)
}

/// Energy-based voice activity detection over the capture tap. Opening a round
/// needs a sustained level and ending one needs a longer sustained silence, so
/// a click or a breath neither starts nor ends an utterance. The thresholds are
/// deliberately conservative: ambient noise must not open a round, because a
/// recognizer fed noise hallucinates bare interjections.
final class EnergyVad {
  private let startDb: Float
  private let endDb: Float
  private let startHold: TimeInterval
  private let endHold: TimeInterval
  private var hold: TimeInterval = 0
  private(set) var speaking = false
  /// Seconds of detected speech since the last reset.
  private(set) var speechSeconds: TimeInterval = 0

  init(startDb: Float = -35, endDb: Float = -45, startHold: TimeInterval = 0.25, endHold: TimeInterval = 0.7) {
    self.startDb = startDb
    self.endDb = endDb
    self.startHold = startHold
    self.endHold = endHold
  }

  /// Forget the current round's accumulation.
  func reset() {
    speechSeconds = 0
    hold = 0
  }

  /// Feed one captured buffer and report the state after it.
  func process(buffer: AVAudioPCMBuffer) -> Bool {
    let seconds = buffer.format.sampleRate > 0
      ? Double(buffer.frameLength) / buffer.format.sampleRate
      : 0
    let level = EnergyVad.level(of: buffer)
    if speaking {
      speechSeconds += seconds
      hold = level < endDb ? hold + seconds : 0
      if hold >= endHold {
        speaking = false
        hold = 0
      }
    } else {
      hold = level > startDb ? hold + seconds : 0
      if hold >= startHold {
        speaking = true
        hold = 0
      }
    }
    return speaking
  }

  /// RMS level of one buffer in dBFS; an unreadable buffer counts as silence.
  static func level(of buffer: AVAudioPCMBuffer) -> Float {
    let frames = Int(buffer.frameLength)
    guard frames > 0 else { return -120 }
    var sum: Float = 0
    if let channel = buffer.floatChannelData?[0] {
      for index in 0..<frames {
        let sample = channel[index]
        sum += sample * sample
      }
    } else if let channel = buffer.int16ChannelData?[0] {
      for index in 0..<frames {
        let sample = Float(channel[index]) / Float(Int16.max)
        sum += sample * sample
      }
    } else {
      return -120
    }
    let rms = sqrt(sum / Float(frames))
    return 20 * log10(max(rms, 1e-6))
  }
}

/// Playback rendered by the same engine that captures, so the engine's voice
/// processing can cancel it out of the microphone signal. Without this the
/// shell hears itself: the VAD never sees silence while a reply plays, and the
/// recognizer merges both voices into one transcript.
final class DuplexPlayback {
  private let engine: AVAudioEngine
  private let queue = DispatchQueue(label: "pixies-speech.playback")
  private let player = AVAudioPlayerNode()
  private let synthesizer = AVSpeechSynthesizer()
  private let format: AVAudioFormat
  private var currentId: String?
  private var pending = 0
  private var synthesizing = false
  private var announced = false
  private var idleHandler: (() -> Void)?

  /// Whether a playback is in flight.
  var busy: Bool { queue.sync { currentId != nil } }

  /// Run `handler` on the playback queue whenever nothing is left to render.
  func onIdle(_ handler: @escaping () -> Void) {
    queue.async { self.idleHandler = handler }
  }

  init?(engine: AVAudioEngine) {
    // The voice-processing output unit publishes the only format it accepts, and
    // it refuses to initialize when the player reaches it through the main
    // mixer: under voice processing the implicit mixer → output link is what
    // breaks `kAUInitialize`. Connect straight to the output node instead.
    let format = engine.outputNode.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0 else { return nil }
    self.engine = engine
    self.format = format
    engine.attach(player)
    engine.connect(player, to: engine.outputNode, format: format)
  }

  /// Remove the player from the engine again, so a plain capture graph can be
  /// built after voice processing turned out to be unusable.
  func detach() {
    queue.sync {
      halt()
      engine.detach(player)
    }
  }

  /// Speak one utterance synthesized in this process.
  func speak(id: String, text: String, locale: String) {
    queue.async {
      self.begin(id: id)
      let utterance = AVSpeechUtterance(string: text)
      utterance.voice = AVSpeechSynthesisVoice(language: locale)
      utterance.rate = AVSpeechUtteranceDefaultSpeechRate
      self.synthesizing = true
      self.synthesizer.write(utterance) { [weak self] buffer in
        guard let self, let pcm = buffer as? AVAudioPCMBuffer else { return }
        self.queue.async {
          guard self.currentId == id else { return }
          // A zero-length buffer ends the utterance.
          if pcm.frameLength == 0 {
            self.synthesizing = false
            self.finishIfIdle(id: id)
            return
          }
          self.schedule(pcm, id: id)
        }
      }
    }
  }

  /// Play one generated WAV file through this engine.
  func speakFile(id: String, path: String) {
    queue.async {
      self.begin(id: id)
      guard let file = try? AVAudioFile(forReading: URL(fileURLWithPath: path)) else {
        self.fail(id: id, message: "cannot read \(path)")
        return
      }
      // The engine converts the whole file itself. Reading it chunk by chunk and
      // converting each chunk restarts the resampler at every boundary, which is
      // audible as choppy playback.
      self.synthesizing = true
      self.pending = 1
      self.announced = true
      emit(["type": "playback", "id": id, "state": "speaking"])
      self.player.scheduleFile(file, at: nil, completionCallbackType: .dataPlayedBack) { [weak self] _ in
        guard let self else { return }
        self.queue.async {
          guard self.currentId == id else { return }
          self.pending = 0
          self.synthesizing = false
          self.finishIfIdle(id: id)
        }
      }
      self.player.play()
    }
  }

  /// Stop whatever is playing and report it as cancelled.
  func cancel() {
    queue.async {
      guard let id = self.currentId else { return }
      self.halt()
      emit(["type": "playback", "id": id, "state": "cancelled"])
      self.idleHandler?()
    }
  }

  private func begin(id: String) {
    halt()
    currentId = id
  }

  private func halt() {
    if synthesizer.isSpeaking { synthesizer.stopSpeaking(at: .immediate) }
    player.stop()
    pending = 0
    synthesizing = false
    announced = false
    currentId = nil
  }

  private func schedule(_ buffer: AVAudioPCMBuffer, id: String) {
    guard let converted = convert(buffer, to: format) else {
      fail(id: id, message: "unsupported playback format")
      return
    }
    pending += 1
    if !announced {
      announced = true
      emit(["type": "playback", "id": id, "state": "speaking"])
      player.play()
    }
    player.scheduleBuffer(converted, completionCallbackType: .dataPlayedBack) { [weak self] _ in
      guard let self else { return }
      self.queue.async {
        guard self.currentId == id else { return }
        self.pending -= 1
        self.finishIfIdle(id: id)
      }
    }
  }

  private func finishIfIdle(id: String) {
    guard currentId == id, !synthesizing, pending == 0 else { return }
    halt()
    emit(["type": "playback", "id": id, "state": "done"])
    idleHandler?()
  }

  private func fail(id: String, message: String) {
    halt()
    emit(["type": "playback-error", "id": id, "message": message])
    idleHandler?()
  }

  private func convert(_ buffer: AVAudioPCMBuffer, to target: AVAudioFormat) -> AVAudioPCMBuffer? {
    if buffer.format == target { return buffer }
    guard let converter = AVAudioConverter(from: buffer.format, to: target) else { return nil }
    let ratio = target.sampleRate / buffer.format.sampleRate
    let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up)) + 1
    guard let output = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return nil }
    var error: NSError?
    var provided = false
    let status = converter.convert(to: output, error: &error) { _, inputStatus in
      if provided {
        inputStatus.pointee = .noDataNow
        return nil
      }
      provided = true
      inputStatus.pointee = .haveData
      return buffer
    }
    guard error == nil, status != .error, output.frameLength > 0 else { return nil }
    return output
  }
}

/// One live recognition round, driven by the VAD: a round opens on speech onset
/// and ends on a sustained silence so SFSpeechRecognizer marks the result final.
/// Rounds are restarted from the tap (recognition tasks cap out around one
/// minute), so there is no separate restart timer.
final class RecognitionLoop {
  private enum Round {
    case idle
    case open
    case ending
  }

  private let recognizer: SFSpeechRecognizer
  /// Replaced per start attempt: enabling voice processing and turning it off
  /// again leaves this instance's output unit with an invalid hardware format.
  private var engine = AVAudioEngine()
  /// Rebuilt per attempt: voice processing delivers a much quieter signal than
  /// the raw microphone, so its thresholds differ from the plain graph's.
  private var vad = EnergyVad()
  /// Linear gain applied to what the recognizer is fed.
  private var gain: Float = 1
  /// The last moments of capture, so a round can start with the audio the VAD
  /// needed to confirm speech.
  private var preroll: [AVAudioPCMBuffer] = []
  private let prerollBuffers = 5
  /// Speech shorter than this is treated as noise, not an utterance.
  private let minSpeechSeconds: TimeInterval = 0.3
  private var playback: DuplexPlayback?
  private var idleHandler: (() -> Void)?
  private var request: SFSpeechAudioBufferRecognitionRequest?
  private var task: SFSpeechRecognitionTask?
  private var round: Round = .idle
  private var generation = 0
  private var lastPartial = ""
  private var consecutiveFailures = 0
  /// Capture diagnostics: how many buffers the tap delivered and when the last
  /// one-second report went out.
  private var tapCount = 0
  private var lastTrace = Date(timeIntervalSince1970: 0)
  /// Whether the recognizer is fed the native capture buffer instead of the
  /// downmixed copy, after it rejected the copy.
  private var appendOriginal = false
  private var stopped = false
  private var started = false
  private var speechReported = false

  init(recognizer: SFSpeechRecognizer) {
    self.recognizer = recognizer
  }

  /// Speak one utterance through this engine so voice processing cancels it.
  func speak(id: String, text: String, locale: String) {
    guard !stopped else {
      emit(["type": "playback-error", "id": id, "message": "the listener stopped capturing"])
      return
    }
    guard let playback else {
      emit(["type": "playback-error", "id": id, "message": "duplex playback is unavailable"])
      return
    }
    playback.speak(id: id, text: text, locale: locale)
  }

  /// Play one generated WAV file through this engine.
  func speakFile(id: String, path: String) {
    guard !stopped else {
      emit(["type": "playback-error", "id": id, "message": "the listener stopped capturing"])
      return
    }
    guard let playback else {
      emit(["type": "playback-error", "id": id, "message": "duplex playback is unavailable"])
      return
    }
    playback.speakFile(id: id, path: path)
  }

  /// Stop the running playback, if any.
  func cancelSpeech() {
    playback?.cancel()
  }

  /// Run `handler` once nothing is left to render.
  func onPlaybackIdle(_ handler: @escaping () -> Void) {
    idleHandler = handler
  }

  /// Stop capture and recognition but keep rendering a playback already in
  /// flight: turning listening off must not cut a reply. The idle handler runs
  /// as soon as nothing is left to render, so the caller can exit.
  func stopListening() {
    stopped = true
    teardownRound()
    if started {
      engine.inputNode.removeTap(onBus: 0)
      started = false
    }
    guard let playback else {
      idleHandler?()
      return
    }
    playback.onIdle { [weak self] in self?.idleHandler?() }
    if !playback.busy { idleHandler?() }
  }

  func start() {
    guard !stopped, !started else { return }
    // Voice processing (echo cancellation, noise suppression, automatic gain)
    // removes what this process plays from the microphone signal. It only
    // cancels audio this engine renders, which is why playback moved here.
    // Hosts differ in whether the coupled output unit needs voice processing
    // enabled on it as well, so both configurations are tried before giving up.
    let wantDuplex = ProcessInfo.processInfo.environment["DSH_PIXIES_SPEECH_DUPLEX"] != "0"
    if wantDuplex {
      var failures: [String] = []
      for bothNodes in [false, true] {
        if let failure = attempt(duplex: true, bothNodes: bothNodes) {
          failures.append(bothNodes ? "input+output: \(failure)" : "input: \(failure)")
          continue
        }
        emit(["type": "ready", "duplex": true])
        return
      }
      emit(["type": "warning", "message": "echo cancellation unavailable (\(failures.joined(separator: "; "))); listening without it"])
    }
    if let failure = attempt(duplex: false, bothNodes: false) {
      // A machine without an output device cannot start any capture graph; say
      // so instead of leaving the CoreAudio assertion as the whole explanation.
      let output = AVAudioEngine().outputNode.outputFormat(forBus: 0)
      if output.sampleRate == 0 || output.channelCount == 0 {
        emitError("\(failure); no audio output device is available")
      }
      emitError(failure)
    }
    emit(["type": "ready", "duplex": false])
  }

  /// Build one capture graph and start the engine.
  /// - Parameters:
  ///   - duplex: whether playback renders through this engine with voice processing.
  ///   - bothNodes: whether the output node enables voice processing too.
  /// - Returns: `nil` once the engine runs, otherwise why this graph is unusable.
  private func attempt(duplex: Bool, bothNodes: Bool) -> String? {
    // Each attempt gets its own engine: voice processing couples input and
    // output, and an instance that had it enabled reports an invalid output
    // hardware format afterwards, which fails even a plain capture graph.
    engine = AVAudioEngine()
    let input = engine.inputNode
    // Measured on a voice-processing graph: speech sits around -52…-64 dBFS and
    // silence around -76…-82 dBFS, far below the raw microphone's levels.
    let startDb = Self.envDb("DSH_PIXIES_VAD_START_DB", duplex ? -45 : -35)
    let endDb = Self.envDb("DSH_PIXIES_VAD_END_DB", duplex ? -52 : -45)
    // The endpoint hold is the fixed cost every instruction pays before it is
    // even routed, so it is shorter than the conservative default.
    let endHold = Self.envSeconds("DSH_PIXIES_VAD_END_HOLD", 0.45)
    vad = EnergyVad(startDb: startDb, endDb: endDb, endHold: endHold)
    // Voice processing attenuates the signal; the recognizer needs a healthier
    // level than the VAD does.
    let gainDb = Self.envDb("DSH_PIXIES_SPEECH_GAIN_DB", duplex ? 18 : 0)
    gain = pow(10, gainDb / 20)
    var created: DuplexPlayback?
    if duplex {
      do {
        try input.setVoiceProcessingEnabled(true)
        if bothNodes { try engine.outputNode.setVoiceProcessingEnabled(true) }
      } catch {
        return "voice processing unavailable: \(error.localizedDescription)"
      }
      created = DuplexPlayback(engine: engine)
      if created == nil {
        return "the output node publishes no format for in-process playback"
      }
    }
    let format = input.outputFormat(forBus: 0)
    guard format.sampleRate > 0 else {
      created?.detach()
      return "no input format available (no microphone?)"
    }
    input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
      guard let self, !self.stopped else { return }
      self.handle(buffer: buffer)
    }
    do {
      engine.prepare()
      try engine.start()
    } catch {
      input.removeTap(onBus: 0)
      engine.stop()
      created?.detach()
      return "engine start failed: \(error)"
    }
    playback = created
    started = true
    emit([
      "type": "diagnostic",
      "message": "capture started duplex=\(duplex) vad start=\(String(format: "%.0f", startDb))dBFS"
        + " end=\(String(format: "%.0f", endDb))dBFS gain=\(String(format: "%.0f", gainDb))dB",
    ])
    return nil
  }

  /// A dBFS threshold from the environment, or the fallback for this graph.
  private static func envDb(_ name: String, _ fallback: Float) -> Float {
    guard let raw = ProcessInfo.processInfo.environment[name], let value = Float(raw) else { return fallback }
    return value
  }

  /// A duration in seconds from the environment, or the fallback for this graph.
  private static func envSeconds(_ name: String, _ fallback: TimeInterval) -> TimeInterval {
    guard let raw = ProcessInfo.processInfo.environment[name], let value = TimeInterval(raw), value > 0 else {
      return fallback
    }
    return value
  }

  /// Whether the recognizer merely found no speech in the audio it was given.
  /// Treating that as a failure once silenced the shell for a whole session.
  private static func isNoSpeech(_ error: Error) -> Bool {
    let nsError = error as NSError
    if nsError.domain == "kAFAssistantErrorDomain" && nsError.code == 203 { return true }
    return error.localizedDescription.localizedCaseInsensitiveContains("no speech detected")
  }

  func stop() {
    stopped = true
    playback?.cancel()
    teardownRound()
    if started {
      engine.inputNode.removeTap(onBus: 0)
      engine.stop()
      started = false
    }
  }

  private func handle(buffer original: AVAudioPCMBuffer) {
    let buffer = mono(original)
    let speaking = vad.process(buffer: buffer)
    reportSpeech(speaking)
    traceCapture(original: original, level: EnergyVad.level(of: buffer))
    // Keep the last moments of capture: the VAD needs sustained speech before it
    // opens a round, and without this pre-roll the first syllable never reaches
    // the recognizer ("读一首诗" came back as "一首诗").
    preroll.append(buffer)
    if preroll.count > prerollBuffers { preroll.removeFirst() }
    switch (speaking, round) {
    case (true, .idle):
      beginRound()
      if appendOriginal {
        request?.append(original)
      } else {
        for kept in preroll { request?.append(gained(kept)) }
      }
    case (true, .open):
      request?.append(appendOriginal ? original : gained(buffer))
    case (false, .open):
      // Too short to be an utterance: noise that opened the round must never
      // become a transcript, so the round is dropped without a final result.
      if vad.speechSeconds < minSpeechSeconds {
        teardownRound()
        return
      }
      // Endpoint: stop the inflow so the recognizer finalizes this utterance.
      round = .ending
      request?.endAudio()
    default:
      break
    }
  }

  private func reportSpeech(_ speaking: Bool) {
    guard speechReported != speaking else { return }
    speechReported = speaking
    emit(["type": "vad", "speech": speaking])
  }

  /// Once a second, report what the tap delivers and at what level. Without this
  /// "the shell hears nothing" is indistinguishable from "the shell is not
  /// listening": the transcript stream is empty in both cases.
  private func traceCapture(original: AVAudioPCMBuffer, level: Float) {
    tapCount += 1
    let now = Date()
    guard now.timeIntervalSince(lastTrace) >= 1 else { return }
    lastTrace = now
    let format = original.format
    var perChannel: [String] = []
    if let data = original.floatChannelData {
      let frames = Int(original.frameLength)
      for channel in 0..<Int(format.channelCount) {
        var sum: Float = 0
        let pointer = data[channel]
        for index in 0..<frames { sum += pointer[index] * pointer[index] }
        let rms = sqrt(sum / Float(max(frames, 1)))
        perChannel.append(String(format: "%.0f", 20 * log10(max(rms, 1e-6))))
      }
    }
    emit([
      "type": "diagnostic",
      "message": "capture taps=\(tapCount) \(Int(format.sampleRate))Hz/\(format.channelCount)ch"
        + " interleaved=\(format.isInterleaved) float=\(original.floatChannelData != nil)"
        + " frames=\(original.frameLength) level=\(String(format: "%.1f", level))dBFS"
        + " channels=[\(perChannel.joined(separator: ","))]",
    ])
  }

  private func beginRound() {
    generation += 1
    let token = generation
    let request = SFSpeechAudioBufferRecognitionRequest()
    request.shouldReportPartialResults = true
    self.request = request
    self.round = .open
    lastPartial = ""
    task = recognizer.recognitionTask(with: request) { [weak self] result, error in
      guard let self, !self.stopped, token == self.generation else { return }
      if let result {
        let text = result.bestTranscription.formattedString
        if result.isFinal {
          if !text.isEmpty {
            self.consecutiveFailures = 0
            emit(["type": "final", "text": text])
          }
          self.teardownRound()
        } else if !text.isEmpty, text != self.lastPartial {
          self.lastPartial = text
          self.consecutiveFailures = 0
          emit(["type": "partial", "text": text])
        }
      }
      if let error {
        // Noise that opened a round is not a failure: the recognizer is right
        // that there was no speech, so nothing is broken and nothing is shown.
        if Self.isNoSpeech(error) {
          emit([
            "type": "diagnostic",
            "message": "round ended without speech (\(error.localizedDescription))",
          ])
          self.teardownRound()
          return
        }
        self.consecutiveFailures += 1
        // A recognizer that rejects one buffer format must not silence the
        // shell: say what failed, and try the other format on the next round.
        if !self.appendOriginal {
          self.appendOriginal = true
          emit([
            "type": "warning",
            "message": "recognition rejected the downmixed buffer (\(error.localizedDescription)); retrying with the native capture format",
          ])
        } else if self.consecutiveFailures <= 3 {
          emit(["type": "warning", "message": "recognition failed: \(error.localizedDescription)"])
        }
        if self.consecutiveFailures > 5 {
          emitError("recognition failed repeatedly: \(error)")
        }
        self.teardownRound()
      }
    }
  }

  /// Voice processing hands over a multi-channel buffer whose layout differs per
  /// host, so the microphone is not reliably channel 0. The loudest channel is
  /// used unless `DSH_PIXIES_SPEECH_CHANNEL` pins one.
  private func mono(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer {
    let channels = Int(buffer.format.channelCount)
    guard channels > 1,
          let data = buffer.floatChannelData,
          let format = AVAudioFormat(standardFormatWithSampleRate: buffer.format.sampleRate, channels: 1),
          let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: buffer.frameLength),
          let target = output.floatChannelData?[0] else { return buffer }
    let frames = Int(buffer.frameLength)
    var source = data[0]
    if let pinned = Self.pinnedChannel, pinned < channels {
      source = data[pinned]
    } else {
      var best: Float = -1
      for channel in 0..<channels {
        var sum: Float = 0
        let pointer = data[channel]
        for index in 0..<frames { sum += pointer[index] * pointer[index] }
        if sum > best {
          best = sum
          source = pointer
        }
      }
    }
    output.frameLength = buffer.frameLength
    for index in 0..<frames { target[index] = source[index] }
    return output
  }

  /// A channel index pinned through `DSH_PIXIES_SPEECH_CHANNEL`, if any.
  private static let pinnedChannel: Int? = {
    guard let raw = ProcessInfo.processInfo.environment["DSH_PIXIES_SPEECH_CHANNEL"],
          let value = Int(raw), value >= 0 else { return nil }
    return value
  }()

  /// A copy scaled for the recognizer. Voice processing hands over a very quiet
  /// signal (speech around -52…-64 dBFS), and a recognizer fed that quietly
  /// loses accuracy; the VAD keeps reading the untouched buffer.
  private func gained(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer {
    guard gain != 1,
          let source = buffer.floatChannelData?[0],
          let output = AVAudioPCMBuffer(pcmFormat: buffer.format, frameCapacity: buffer.frameLength),
          let target = output.floatChannelData?[0] else { return buffer }
    output.frameLength = buffer.frameLength
    for index in 0..<Int(buffer.frameLength) { target[index] = source[index] * gain }
    return output
  }

  private func teardownRound() {
    generation += 1
    task?.cancel()
    task = nil
    request?.endAudio()
    request = nil
    round = .idle
    vad.reset()
  }
}

private var stopSources: [DispatchSourceSignal] = []

func installStopHandlers(onStop: @escaping () -> Void) {
  for signalNumber in [SIGTERM, SIGINT] {
    signal(signalNumber, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: signalNumber, queue: .main)
    source.setEventHandler(handler: onStop)
    source.resume()
    stopSources.append(source)
  }
}

/// Read NDJSON control lines from stdin; stdin EOF (the Node controller's
/// primary stop signal) ends the listener.
func watchStdin(onLine: @escaping (String) -> Void, onEnd: @escaping () -> Void) {
  DispatchQueue.global().async {
    let handle = FileHandle.standardInput
    var buffer = Data()
    while true {
      let data = handle.availableData
      if data.isEmpty { break }
      buffer.append(data)
      while let newline = buffer.firstIndex(of: 0x0A) {
        let line = String(data: buffer.subdata(in: buffer.startIndex..<newline), encoding: .utf8) ?? ""
        buffer.removeSubrange(buffer.startIndex...newline)
        onLine(line)
      }
    }
    onEnd()
  }
}

func listen(locale: String) -> Never {
  guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: locale)) else {
    emitError("recognizer unavailable for locale \(locale)")
  }
  SFSpeechRecognizer.requestAuthorization { status in
    guard status == .authorized else {
      emitError("speech recognition not authorized (status \(status.rawValue)); grant access in System Settings > Privacy & Security > Speech Recognition")
    }
    AVCaptureDevice.requestAccess(for: .audio) { granted in
      guard granted else {
        emitError("microphone access denied; grant access in System Settings > Privacy & Security > Microphone")
      }
      let loop = RecognitionLoop(recognizer: recognizer)
      let shutdown = { loop.stop(); exit(0) }
      loop.onPlaybackIdle { shutdown() }
      installStopHandlers(onStop: shutdown)
      watchStdin(onLine: { line in
        guard let data = line.data(using: .utf8),
              let payload = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = payload["type"] as? String else { return }
        switch type {
        case "speak":
          guard let id = payload["id"] as? String, let text = payload["text"] as? String else { return }
          loop.speak(id: id, text: text, locale: payload["locale"] as? String ?? locale)
        case "speak-wav":
          guard let id = payload["id"] as? String, let path = payload["path"] as? String else { return }
          loop.speakFile(id: id, path: path)
        case "cancel-speech":
          loop.cancelSpeech()
        case "stop-listening":
          loop.stopListening()
        default:
          break
        }
      }, onEnd: shutdown)
      loop.start()
    }
  }
  dispatchMain()
}

/// One spoken reply. AVSpeechSynthesizer is asynchronous, so the CLI stays
/// alive on dispatchMain() until the delegate reports a terminal utterance.
// AVSpeechSynthesizer is not Sendable; the synthesizer is only touched on the
// main queue (dispatchMain), so the unchecked conformance is accurate here.
final class SpeechSpeaker: NSObject, @unchecked Sendable, AVSpeechSynthesizerDelegate {
  private let synthesizer = AVSpeechSynthesizer()

  func start(text: String, locale: String) {
    let utterance = AVSpeechUtterance(string: text)
    // A nil voice is fine: the system default speaks the text, and a missing
    // locale-specific voice must not turn a successful reply into an error.
    utterance.voice = AVSpeechSynthesisVoice(language: locale)
    utterance.rate = AVSpeechUtteranceDefaultSpeechRate
    synthesizer.delegate = self
    synthesizer.speak(utterance)
    emit(["type": "speaking"])
  }

  func stop() {
    synthesizer.stopSpeaking(at: .immediate)
  }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    emit(["type": "done"])
    exit(0)
  }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
    emit(["type": "cancelled"])
    exit(0)
  }
}

/// Try every voice-processing graph this host might accept and report each
/// outcome. Voice processing couples input and output into one unit, and which
/// graph initializes differs per host, so guessing through the app costs a
/// restart per attempt; this reports the whole matrix in one run.
func duplexProbe() -> Never {
  struct Config {
    let name: String
    let voiceProcessing: Bool
    let bothNodes: Bool
    /// `none`, `mixer` (player → mainMixerNode) or `output` (player → outputNode).
    let graph: String
  }
  let configs = [
    Config(name: "plain-capture", voiceProcessing: false, bothNodes: false, graph: "none"),
    Config(name: "vpio-input-no-player", voiceProcessing: true, bothNodes: false, graph: "none"),
    Config(name: "vpio-input-mixer", voiceProcessing: true, bothNodes: false, graph: "mixer"),
    Config(name: "vpio-input-output-node", voiceProcessing: true, bothNodes: false, graph: "output"),
    Config(name: "vpio-both-mixer", voiceProcessing: true, bothNodes: true, graph: "mixer"),
    Config(name: "vpio-both-output-node", voiceProcessing: true, bothNodes: true, graph: "output"),
  ]
  for config in configs {
    let engine = AVAudioEngine()
    var notes: [String] = []
    var result = "ok"
    if config.voiceProcessing {
      do {
        try engine.inputNode.setVoiceProcessingEnabled(true)
        if config.bothNodes { try engine.outputNode.setVoiceProcessingEnabled(true) }
      } catch {
        result = "enable-failed: \(error.localizedDescription)"
      }
    }
    let inputFormat = engine.inputNode.outputFormat(forBus: 0)
    let outputFormat = engine.outputNode.outputFormat(forBus: 0)
    notes.append("in=\(Int(inputFormat.sampleRate))Hz/\(inputFormat.channelCount)ch")
    notes.append("out=\(Int(outputFormat.sampleRate))Hz/\(outputFormat.channelCount)ch")
    var tapped = false
    if result == "ok" {
      if config.graph != "none" {
        let player = AVAudioPlayerNode()
        engine.attach(player)
        engine.connect(player, to: config.graph == "mixer" ? engine.mainMixerNode : engine.outputNode, format: outputFormat)
      }
      if inputFormat.sampleRate > 0 {
        engine.inputNode.installTap(onBus: 0, bufferSize: 1024, format: inputFormat) { _, _ in }
        tapped = true
      }
      engine.prepare()
      do {
        try engine.start()
      } catch {
        result = "start-failed: \(error)"
      }
      if tapped { engine.inputNode.removeTap(onBus: 0) }
      engine.stop()
    }
    emit(["type": "probe-result", "config": config.name, "result": result, "notes": notes.joined(separator: " ")])
  }
  exit(0)
}

func speak(text: String, locale: String) -> Never {
  let speaker = SpeechSpeaker()
  installStopHandlers(onStop: { speaker.stop(); exit(0) })
  speaker.start(text: text, locale: locale)
  dispatchMain()
}

let arguments = CommandLine.arguments
let subcommand = arguments.count > 1 ? arguments[1] : ""
switch subcommand {
case "probe":
  probe()
case "duplex-probe":
  duplexProbe()
case "listen":
  var locale = ProcessInfo.processInfo.environment["DSH_PIXIES_SPEECH_LOCALE"] ?? "zh-CN"
  if let index = arguments.firstIndex(of: "--locale"), index + 1 < arguments.count {
    locale = arguments[index + 1]
  }
  listen(locale: locale)
case "speak":
  guard arguments.count > 2, !arguments[2].isEmpty else {
    emitError("usage: pixies-speech speak <text> [--locale zh-CN]")
  }
  var locale = ProcessInfo.processInfo.environment["DSH_PIXIES_SPEAK_LOCALE"] ?? "zh-CN"
  if let index = arguments.firstIndex(of: "--locale"), index + 1 < arguments.count {
    locale = arguments[index + 1]
  }
  speak(text: arguments[2], locale: locale)
default:
  emitError("usage: pixies-speech probe | pixies-speech duplex-probe | pixies-speech listen [--locale zh-CN] | pixies-speech speak <text> [--locale zh-CN]")
}
