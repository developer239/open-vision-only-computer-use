#include "Detector.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <filesystem>
#include <format>
#include <fstream>
#include <limits>

#include <nlohmann/json.hpp>

namespace familiar {

namespace {

constexpr float kMinConfidence = 0.5F;
constexpr std::array<float, 3> kImageNetMean{0.485F, 0.456F, 0.406F};
constexpr std::array<float, 3> kImageNetDeviation{0.229F, 0.224F, 0.225F};
constexpr float kMaxChannel = 255.0F;
constexpr const char* kInputName = "pixel_values";
constexpr std::array<const char*, 2> kOutputNames{"logits", "pred_boxes"};
constexpr std::size_t kBoxValues = 4;

// Nearest sampling is enough: the model works at a fraction of screen size, and
// this runs on every detection.
void fillInput(
    const Frame& frame, const std::size_t size, std::vector<float>& input
) {
  const auto pixels = frame.pixels.get();

  for (std::size_t y = 0; y < size; y++) {
    const auto row = pixels + (y * frame.height / size) * frame.bytesPerRow;

    for (std::size_t x = 0; x < size; x++) {
      const auto pixel = row + (x * frame.width / size) * 4;
      const auto index = y * size + x;

      for (std::size_t channel = 0; channel < 3; channel++) {
        const auto value = static_cast<float>(pixel[2 - channel]) / kMaxChannel;

        input[channel * size * size + index] =
            (value - kImageNetMean[channel]) / kImageNetDeviation[channel];
      }
    }
  }
}

}  // namespace

std::expected<std::unique_ptr<Detector>, std::string> Detector::load(
    const std::string& modelPath
) {
  auto metadataPath = std::filesystem::path(modelPath);
  metadataPath.replace_extension(".json");
  std::ifstream metadataFile(metadataPath);

  if (!metadataFile) {
    return std::unexpected(std::format("Read {}", metadataPath.string()));
  }

  try {
    const auto metadata = nlohmann::json::parse(metadataFile);
    const auto inputSize = metadata.at("inputSize").get<std::size_t>();
    auto labels = metadata.at("labels").get<std::vector<std::string>>();

    if (inputSize == 0 || labels.empty()) {
      return std::unexpected(
          std::format("{} needs an input size and labels", metadataPath.string())
      );
    }

    // The environment has to exist before any other ONNX Runtime object.
    Ort::Env env(ORT_LOGGING_LEVEL_ERROR, "familiar");
    Ort::SessionOptions options;
    options.AppendExecutionProvider("WebGPU");

#ifdef _WIN32
    const auto path = std::filesystem::path(modelPath).wstring();
    Ort::Session session(env, path.c_str(), options);
#else
    Ort::Session session(env, modelPath.c_str(), options);
#endif

    return std::unique_ptr<Detector>(
        new Detector(
            std::move(env), std::move(session), inputSize, std::move(labels)
        )
    );
  } catch (const std::exception& error) {
    return std::unexpected(std::format("Load {}: {}", modelPath, error.what()));
  }
}

Detector::Detector(
    Ort::Env env, Ort::Session session, const std::size_t inputSize,
    std::vector<std::string> labels
)
    : env_(std::move(env)),
      session_(std::move(session)),
      labels_(std::move(labels)),
      inputSize_(inputSize),
      input_(3 * inputSize * inputSize) {}

std::expected<std::vector<DetectedObject>, std::string> Detector::detect(
    const Frame& frame, const DesktopRect& shows
) {
  fillInput(frame, inputSize_, input_);

  try {
    const auto memory =
        Ort::MemoryInfo::CreateCpu(OrtDeviceAllocator, OrtMemTypeCPU);
    const std::array<std::int64_t, 4> shape{
        1,
        3,
        static_cast<std::int64_t>(inputSize_),
        static_cast<std::int64_t>(inputSize_),
    };
    const auto tensor = Ort::Value::CreateTensor<float>(
        memory,
        input_.data(),
        input_.size(),
        shape.data(),
        shape.size()
    );
    const auto outputs = session_.Run(
        Ort::RunOptions{nullptr},
        &kInputName,
        &tensor,
        1,
        kOutputNames.data(),
        kOutputNames.size()
    );

    const auto logitsShape =
        outputs[0].GetTensorTypeAndShapeInfo().GetShape();
    const auto queryCount = static_cast<std::size_t>(logitsShape[1]);
    const auto classCount = static_cast<std::size_t>(logitsShape[2]);
    const auto logits = outputs[0].GetTensorData<float>();
    const auto boxes = outputs[1].GetTensorData<float>();
    std::vector<DetectedObject> objects;

    for (std::size_t query = 0; query < queryCount; query++) {
      const auto scores = logits + query * classCount;
      const auto best = std::max_element(scores, scores + classCount);
      const auto confidence = 1.0F / (1.0F + std::exp(-*best));
      const auto classId = static_cast<std::size_t>(best - scores);

      if (confidence < kMinConfidence || classId >= labels_.size()) continue;

      // Normalized center and size, relative to the whole frame.
      const auto box = boxes + query * kBoxValues;
      const auto width = box[2] * shows.width;
      const auto height = box[3] * shows.height;

      objects.push_back({
          .label = labels_[classId],
          .confidence = confidence,
          .x = shows.x + box[0] * shows.width - width / 2,
          .y = shows.y + box[1] * shows.height - height / 2,
          .width = width,
          .height = height,
      });
    }

    std::ranges::stable_sort(
        objects,
        std::ranges::greater{},
        &DetectedObject::confidence
    );

    return objects;
  } catch (const std::exception& error) {
    return std::unexpected(std::format("Detect: {}", error.what()));
  }
}

}  // namespace familiar
