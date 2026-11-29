#include "Ocr.h"

#include <format>

#import <CoreGraphics/CoreGraphics.h>
#import <Vision/Vision.h>

namespace computer_use {

std::expected<std::vector<RecognizedLine>, std::string> recognizeText(
    const unsigned char* pixels, const int width, const int height,
    const int bytesPerRow
) {
  @autoreleasepool {
    const auto colors = CGColorSpaceCreateDeviceRGB();
    const auto context = CGBitmapContextCreate(
        const_cast<unsigned char*>(pixels),
        width,
        height,
        8,
        bytesPerRow,
        colors,
        kCGImageAlphaPremultipliedFirst | kCGBitmapByteOrder32Little
    );
    const auto image = CGBitmapContextCreateImage(context);

    CGContextRelease(context);
    CGColorSpaceRelease(colors);

    if (!image) return std::unexpected("Create image to read");

    auto* request = [[[VNRecognizeTextRequest alloc] init] autorelease];
    request.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
    // Correction turns counters like 24/25 into words.
    request.usesLanguageCorrection = NO;

    auto* handler = [[[VNImageRequestHandler alloc] initWithCGImage:image options:@{}] autorelease];
    NSError* error = nil;
    const auto didRead = [handler performRequests:@[ request ] error:&error];

    CGImageRelease(image);

    if (!didRead) {
      return std::unexpected(
          std::format("Read text: {}", error.localizedDescription.UTF8String)
      );
    }

    std::vector<RecognizedLine> lines;

    for (VNRecognizedTextObservation* observation in request.results) {
      auto* candidate = [observation topCandidates:1].firstObject;
      if (!candidate) continue;

      // Vision's boxes are normalized, with the origin at the bottom left.
      const auto box = observation.boundingBox;

      lines.push_back({
          .text = candidate.string.UTF8String,
          .x = static_cast<float>(box.origin.x * width),
          .y = static_cast<float>((1 - box.origin.y - box.size.height) * height),
          .width = static_cast<float>(box.size.width * width),
          .height = static_cast<float>(box.size.height * height),
      });
    }

    return lines;
  }
}

}  // namespace computer_use
