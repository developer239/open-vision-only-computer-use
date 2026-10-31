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

namespace familiar {

namespace {

constexpr int kSampleRate = 16000;
constexpr std::size_t kFrameSamples = kSampleRate * 30 / 1000;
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
    const auto isLoud =
        level > std::max(kMinimumLoudness, noiseFloor_ * kLoudnessAboveNoise);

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

      if (const auto utterance = detector.feed(heard)) raw->report(*utterance);
    }
  });

  return listener;
}

std::expected<std::unique_ptr<SpeechListener>, std::string> SpeechListener::fromFile(
    const std::string& path, OnSpeech onSpeech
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

  // Silence on the end, so that the last words count as finished.
  samples.resize(samples.size() + kFrameSamples * (kQuietFramesToEnd + 1));

  auto listener = std::unique_ptr<SpeechListener>(new SpeechListener(std::move(onSpeech)));

  listener->thread_ = std::jthread(
      [raw = listener.get(), samples = std::move(samples)](const std::stop_token& stop) {
        SpeechDetector detector;

        for (std::size_t at = 0; at < samples.size() && !stop.stop_requested();
             at += kFrameSamples) {
          const auto count = std::min<std::size_t>(kFrameSamples, samples.size() - at);

          if (const auto utterance = detector.feed(std::span(samples).subspan(at, count))) {
            raw->report(*utterance);
          }
        }
      }
  );

  return listener;
}

SpeechListener::~SpeechListener() {
  thread_ = {};

  if (stream_) SDL_DestroyAudioStream(stream_);
}

void SpeechListener::report(const std::span<const std::int16_t> utterance) {
  const auto directory = std::filesystem::temp_directory_path() / "familiar";

  std::filesystem::create_directories(directory);

  const auto path = directory / std::format("speech-{}.wav", utterances_++);

  saveWav(path, utterance);
  onSpeech_(path.string());
}

}  // namespace familiar
