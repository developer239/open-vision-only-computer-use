#pragma once

#include <cstdint>
#include <expected>
#include <functional>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <thread>
#include <vector>

#include <SDL3/SDL.h>

namespace familiar {

// Finds stretches of speech by loudness relative to the room, so that nothing
// has to run on silence.
class SpeechDetector final {
 public:
  // Takes one chunk of samples and returns a whole utterance once one has ended.
  std::optional<std::vector<std::int16_t>> feed(std::span<const std::int16_t> samples);

 private:
  std::vector<std::int16_t> recent_;
  std::vector<std::int16_t> leadIn_;
  std::vector<std::int16_t> utterance_;
  float noiseFloor_ = 0;
  int loudFrames_ = 0;
  int quietFrames_ = 0;
  bool isSpeaking_ = false;
};

// Hears the microphone, or a file in place of it, and reports each utterance as
// a WAV file. The microphone is opened on the thread that creates this.
class SpeechListener final {
 public:
  using OnSpeech = std::function<void(const std::string& path)>;

  static std::expected<std::unique_ptr<SpeechListener>, std::string> fromMicrophone(
      OnSpeech onSpeech
  );
  static std::expected<std::unique_ptr<SpeechListener>, std::string> fromFile(
      const std::string& path, OnSpeech onSpeech
  );

  ~SpeechListener();

 private:
  explicit SpeechListener(OnSpeech onSpeech) : onSpeech_(std::move(onSpeech)) {}

  void report(std::span<const std::int16_t> utterance);

  OnSpeech onSpeech_;
  SDL_AudioStream* stream_ = nullptr;
  int utterances_ = 0;
  std::jthread thread_;
};

}  // namespace familiar
