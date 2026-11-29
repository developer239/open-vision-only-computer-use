#pragma once

#include <atomic>
#include <chrono>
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

namespace computer_use {

// Finds stretches of speech by loudness relative to the room, so that nothing
// has to run on silence.
class SpeechDetector final {
 public:
  // Takes one chunk of samples and returns a whole utterance once one has ended.
  std::optional<std::vector<std::int16_t>> feed(std::span<const std::int16_t> samples);

  // Whether these samples are as loud as speech starts, against the room.
  [[nodiscard]] bool isLoud(std::span<const std::int16_t> samples) const;

  // Drops a half-heard utterance, but keeps what it learned about the room.
  void reset();

 private:
  [[nodiscard]] bool isLouderThanRoom(float level) const;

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
  // An utterance's WAV file, or none for a recording in which nobody spoke.
  using OnSpeech = std::function<void(const std::optional<std::string>& path, bool isRecorded)>;

  static std::expected<std::unique_ptr<SpeechListener>, std::string> fromMicrophone(
      OnSpeech onSpeech
  );
  // A hotkey held from this far into a file to its end, as a user would.
  struct Hold {
    std::chrono::milliseconds from;
    std::function<void(bool isDown)> press;
  };

  static std::expected<std::unique_ptr<SpeechListener>, std::string> fromFile(
      const std::string& path, OnSpeech onSpeech, std::optional<Hold> hold
  );

  ~SpeechListener();

  // While on, everything heard is one recording, reported when it is turned off
  // however short or quiet it is, instead of utterances found by loudness.
  void record(bool isOn);

 private:
  explicit SpeechListener(OnSpeech onSpeech) : onSpeech_(std::move(onSpeech)) {}

  // Runs on the listening thread, which alone touches the members below.
  void hear(SpeechDetector& detector, std::span<const std::int16_t> samples);
  void report(std::span<const std::int16_t> samples, bool isRecorded);

  OnSpeech onSpeech_;
  SDL_AudioStream* stream_ = nullptr;
  std::atomic<bool> isRecording_ = false;
  bool wasRecording_ = false;
  std::vector<std::int16_t> recorded_;
  int loudChunks_ = 0;
  int utterances_ = 0;
  std::jthread thread_;
};

}  // namespace computer_use
