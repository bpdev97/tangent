Pod::Spec.new do |s|
  s.name = 'T3VoiceTranscription'
  s.version = '1.0.0'
  s.summary = 'Local recording conversion for T3 Code dictation.'
  s.author = 'T3 Tools'
  s.homepage = 'https://t3tools.com'
  s.platform = :ios, '18.0'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  # Tangent(FORK-LIVE-001): the system screen picker supplies one existing WebRTC sender.
  s.dependency 'react-native-webrtc'
  s.source_files = '*.{swift,m}'
  s.weak_frameworks = 'ScreenCaptureKit'
  s.frameworks = 'AudioToolbox'
end
