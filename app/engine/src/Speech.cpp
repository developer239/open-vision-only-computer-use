#include "Speech.h"

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstring>
#include <filesystem>
#include <format>
#include <fstream>
#include <utility>

namespace computer_use {

namespace {

constexpr int kSampleRate = 16000;
constexpr auto kFrameDuration = std::chrono::milliseconds(30);
constexpr std::size_t kFrameSamples = kSampleRate * kFrameDuration.count() / 1000;
constexpr std::size_t kLeadInSamples = kSampleRate * 300 / 1000;
constexpr std::size_t kLongestUtteranceSamples = kSampleRate * 15;
constexpr std::size_t kShortestUtteranceSamples = kSampleRate * 400 / 1000;
constexpr int kLoudFramesToStart = 6;
constexpr int kQuietFramesToEnd = 27;
constexpr float kMinimumLoudness = 300;
constexpr float kLoudnessAboveNoise = 3;
constexpr float kNoiseFloorAdaptation = 0.02F;
constexpr auto kMicrophonePollInterval = std::chrono::milliseconds(20);
constexpr int kPollSamples = kFrameSamples;
constexpr SDL_AudioSpec kSpeechFormat{
    .format = SDL_AUDIO_S16,
    .channels = 1,
    .freq = kSampleRate,
};

float loudness(const std::span<const std::int16_t> frame) {
  float sum = 0;

  for (const auto sample : frame) {
    sum += static_cast<float>(sample) * static_cast<float>(sample);
  }

  return std::sqrt(sum / static_cast<float>(frame.size()));
}

template <typename TValue>
void writeLittleEndian(std::ofstream& file, const TValue value) {
  file.write(reinterpret_cast<const char*>(&value), sizeof(value));
}

void saveWav(
    const std::filesystem::path& path, const std::span<const std::int16_t> samples
) {
  constexpr std::uint32_t kFormatChunkBytes = 16;
  constexpr std::uint16_t kPcm = 1;
  constexpr std::uint16_t kBytesPerSample = 2;
  constexpr std::uint32_t kHeaderBytesAfterSize = 36;
  const auto dataBytes = static_cast<std::uint32_t>(samples.size_bytes());
  std::ofstream file(path, std::ios::binary);

  file.write("RIFF", 4);
  writeLittleEndian<std::uint32_t>(file, kHeaderBytesAfterSize + dataBytes);
  file.write("WAVEfmt ", 8);
  writeLittleEndian<std::uint32_t>(file, kFormatChunkBytes);
  writeLittleEndian<std::uint16_t>(file, kPcm);
  writeLittleEndian<std::uint16_t>(file, 1);
  writeLittleEndian<std::uint32_t>(file, kSampleRate);
  writeLittleEndian<std::uint32_t>(file, kSampleRate * kBytesPerSample);
  writeLittleEndian<std::uint16_t>(file, kBytesPerSample);
  writeLittleEndian<std::uint16_t>(file, kBytesPerSample * 8);
  file.write("data", 4);
  writeLittleEndian<std::uint32_t>(file, dataBytes);
  file.write(reinterpret_cast<const char*>(samples.data()), dataBytes);
}

}  // namespace

std::optional<std::vector<std::int16_t>> SpeechDetector::feed(
    const std::span<const std::int16_t> samples
) {
  std::optional<std::vector<std::int16_t>> finished;

  recent_.insert(recent_.end(), samples.begin(), samples.end());

  while (!finished && recent_.size() >= kFrameSamples) {
    const auto frame = std::span(recent_).first(kFrameSamples);
    const auto level = loudness(frame);
    const auto isLoud = isLouderThanRoom(level);

    if (isSpeaking_) {
      utterance_.insert(utterance_.end(), frame.begin(), frame.end());
      quietFrames_ = isLoud ? 0 : quietFrames_ + 1;

      if (quietFrames_ >= kQuietFramesToEnd ||
          utterance_.size() >= kLongestUtteranceSamples) {
        if (utterance_.size() >= kShortestUtteranceSamples) {
          finished = std::exchange(utterance_, {});
        }

        utterance_.clear();
        leadIn_.clear();
        isSpeaking_ = false;
        loudFrames_ = 0;
      }

      recent_.erase(recent_.begin(), recent_.begin() + kFrameSamples);
      continue;
    }

    if (!isLoud) {
      noiseFloor_ += (level - noiseFloor_) * kNoiseFloorAdaptation;
    }

    loudFrames_ = isLoud ? loudFrames_ + 1 : 0;

    if (loudFrames_ >= kLoudFramesToStart) {
      // The frames that proved it was speech, and what came just before them.
      isSpeaking_ = true;
      quietFrames_ = 0;
      utterance_ = leadIn_;
      utterance_.insert(utterance_.end(), frame.begin(), frame.end());
    }

    leadIn_.insert(leadIn_.end(), frame.begin(), frame.end());

    if (leadIn_.size() > kLeadInSamples + kFrameSamples * kLoudFramesToStart) {
      leadIn_.erase(leadIn_.begin(), leadIn_.begin() + kFrameSamples);
    }

    recent_.erase(recent_.begin(), recent_.begin() + kFrameSamples);
  }

  return finished;
}

bool SpeechDetector::isLouderThanRoom(const float level) const {
  return level > std::max(kMinimumLoudness, noiseFloor_ * kLoudnessAboveNoise);
}

bool SpeechDetector::isLoud(const std::span<const std::int16_t> samples) const {
  return isLouderThanRoom(loudness(samples));
}

void SpeechDetector::reset() {
  recent_.clear();
  leadIn_.clear();
  utterance_.clear();
  loudFrames_ = 0;
  quietFrames_ = 0;
  isSpeaking_ = false;
}

std::expected<std::unique_ptr<SpeechListener>, std::string> SpeechListener::fromMicrophone(
    OnSpeech onSpeech
) {
  auto listener = std::unique_ptr<SpeechListener>(new SpeechListener(std::move(onSpeech)));

  listener->stream_ = SDL_OpenAudioDeviceStream(
      SDL_AUDIO_DEVICE_DEFAULT_RECORDING,
      &kSpeechFormat,
      nullptr,
      nullptr
  );
  if (!listener->stream_) {
    return std::unexpected(std::format("Open microphone: {}", SDL_GetError()));
  }

  if (!SDL_ResumeAudioStreamDevice(listener->stream_)) {
    return std::unexpected(std::format("Start microphone: {}", SDL_GetError()));
  }

  listener->thread_ = std::jthread([raw = listener.get()](const std::stop_token& stop) {
    SpeechDetector detector;
    std::array<std::int16_t, kPollSamples> samples{};

    while (!stop.stop_requested()) {
      const auto bytes = SDL_GetAudioStreamData(raw->stream_, samples.data(), sizeof(samples));

      if (bytes <= 0) {
        std::this_thread::sleep_for(kMicrophonePollInterval);
        continue;
      }

      const auto heard = std::span(samples).first(static_cast<std::size_t>(bytes) / sizeof(std::int16_t));

      raw->hear(detector, heard);
    }
  });

  return listener;
}

std::expected<std::unique_ptr<SpeechListener>, std::string> SpeechListener::fromFile(
    const std::string& path, OnSpeech onSpeech, std::optional<Hold> hold
) {
  SDL_AudioSpec spec;
  Uint8* loaded = nullptr;
  Uint32 loadedBytes = 0;

  if (!SDL_LoadWAV(path.c_str(), &spec, &loaded, &loadedBytes)) {
    return std::unexpected(std::format("Load {}: {}", path, SDL_GetError()));
  }

  Uint8* converted = nullptr;
  int convertedBytes = 0;
  const auto isConverted = SDL_ConvertAudioSamples(
      &spec,
      loaded,
      static_cast<int>(loadedBytes),
      &kSpeechFormat,
      &converted,
      &convertedBytes
  );

  SDL_free(loaded);

  if (!isConverted) {
    return std::unexpected(std::format("Convert {}: {}", path, SDL_GetError()));
  }

  std::vector<std::int16_t> samples(static_cast<std::size_t>(convertedBytes) / sizeof(std::int16_t));

  std::memcpy(samples.data(), converted, static_cast<std::size_t>(convertedBytes));
  SDL_free(converted);

  auto listener = std::unique_ptr<SpeechListener>(new SpeechListener(std::move(onSpeech)));

  listener->thread_ = std::jthread(
      [raw = listener.get(), samples = std::move(samples), hold = std::move(hold)](
          const std::stop_token& stop
      ) {
        SpeechDetector detector;
        const std::vector<std::int16_t> silence(kFrameSamples);
        const auto holdFrom = hold ? static_cast<std::size_t>(kSampleRate * hold->from.count() / 1000) : 0;
        auto isHeld = false;
        auto next = std::chrono::steady_clock::now();

        // At the pace a microphone would deliver it, and silent once the file
        // ends, so recording on and off lands where it would on a microphone.
        for (std::size_t at = 0; !stop.stop_requested(); at += kFrameSamples) {
          if (hold && !isHeld && at >= holdFrom && at < samples.size()) {
            hold->press(true);
            isHeld = true;

            // A user speaks once they see Vision listening, not before.
            while (!raw->isRecording_ && !stop.stop_requested()) {
              std::this_thread::sleep_for(kFrameDuration);
            }

            next = std::chrono::steady_clock::now();
          }

          if (isHeld && at >= samples.size()) {
            hold->press(false);
            isHeld = false;
          }

          const auto count = at < samples.size() ? std::min(kFrameSamples, samples.size() - at) : 0;

          raw->hear(detector, count > 0 ? std::span(samples).subspan(at, count) : std::span(silence));
          next += kFrameDuration;
          std::this_thread::sleep_until(next);
        }
      }
  );

  return listener;
}

SpeechListener::~SpeechListener() {
  thread_ = {};

  if (stream_) SDL_DestroyAudioStream(stream_);
}

void SpeechListener::record(const bool isOn) { isRecording_ = isOn; }

void SpeechListener::hear(
    SpeechDetector& detector, const std::span<const std::int16_t> samples
) {
  if (isRecording_) {
    if (!wasRecording_) {
      detector.reset();
      recorded_.clear();
      loudChunks_ = 0;
      wasRecording_ = true;
    }

    recorded_.insert(recorded_.end(), samples.begin(), samples.end());

    if (detector.isLoud(samples)) loudChunks_++;

    return;
  }

  if (wasRecording_) {
    wasRecording_ = false;

    // Loud for as long as the detector needs to hear speech start, or nobody
    // spoke, and speech recognition would only make words up from the silence.
    if (loudChunks_ >= kLoudFramesToStart) {
      report(recorded_, true);
    } else {
      onSpeech_(std::nullopt, true);
    }
  }

  if (const auto utterance = detector.feed(samples)) report(*utterance, false);
}

void SpeechListener::report(const std::span<const std::int16_t> samples, const bool isRecorded) {
  const auto directory = std::filesystem::temp_directory_path() / "computer-use";

  std::filesystem::create_directories(directory);

  const auto path = directory / std::format("speech-{}.wav", utterances_++);

  saveWav(path, samples);
  onSpeech_(path.string(), isRecorded);
}

}  // namespace computer_use
