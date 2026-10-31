#include "Ocr.h"

#include <algorithm>
#include <format>
#include <limits>
#include <span>

#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Graphics.Imaging.h>
#include <winrt/Windows.Media.Ocr.h>
#include <winrt/Windows.Security.Cryptography.h>
#include <winrt/Windows.Storage.Streams.h>

namespace familiar {

namespace {

namespace imaging = winrt::Windows::Graphics::Imaging;

}  // namespace

std::expected<std::vector<RecognizedLine>, std::string> recognizeText(
    const unsigned char* pixels, const int width, const int height,
    const int bytesPerRow
) {
  try {
    // Waiting on the result below is not allowed on a single-threaded apartment.
    static thread_local const auto apartment = [] {
      winrt::init_apartment(winrt::apartment_type::multi_threaded);

      return true;
    }();
    (void)apartment;

    const auto engine =
        winrt::Windows::Media::Ocr::OcrEngine::TryCreateFromUserProfileLanguages();
    if (!engine) return std::unexpected("No OCR language is installed in Windows");

    imaging::SoftwareBitmap bitmap(
        imaging::BitmapPixelFormat::Bgra8,
        width,
        height,
        imaging::BitmapAlphaMode::Premultiplied
    );
    std::vector<std::uint8_t> packed(
        static_cast<std::size_t>(width) * height * 4
    );

    for (int y = 0; y < height; y++) {
      std::copy_n(
          pixels + static_cast<std::size_t>(y) * bytesPerRow,
          static_cast<std::size_t>(width) * 4,
          packed.begin() + static_cast<std::ptrdiff_t>(y) * width * 4
      );
    }

    bitmap.CopyFromBuffer(
        winrt::Windows::Security::Cryptography::CryptographicBuffer::CreateFromByteArray(
            packed
        )
    );

    std::vector<RecognizedLine> lines;

    for (const auto& line : engine.RecognizeAsync(bitmap).get().Lines()) {
      auto left = std::numeric_limits<float>::max();
      auto top = std::numeric_limits<float>::max();
      float right = 0;
      float bottom = 0;

      for (const auto& word : line.Words()) {
        const auto box = word.BoundingRect();

        left = std::min(left, box.X);
        top = std::min(top, box.Y);
        right = std::max(right, box.X + box.Width);
        bottom = std::max(bottom, box.Y + box.Height);
      }

      lines.push_back({
          .text = winrt::to_string(line.Text()),
          .x = left,
          .y = top,
          .width = right - left,
          .height = bottom - top,
      });
    }

    return lines;
  } catch (const winrt::hresult_error& error) {
    return std::unexpected(
        std::format("Read text: {}", winrt::to_string(error.message()))
    );
  }
}

}  // namespace familiar
