#include "App.h"

#import <AVFoundation/AVFoundation.h>
#import <ApplicationServices/ApplicationServices.h>

namespace computer_use {

// Each request puts Vision in its list under Privacy & Security and, the
// first time, shows macOS's own prompt, so the user never has to add it by hand.
std::vector<std::string> requestPermissions() {
  std::vector<std::string> missing;
  NSDictionary* prompt = @{(__bridge NSString*)kAXTrustedCheckOptionPrompt : @YES};

  if (!AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)prompt)) {
    missing.emplace_back("Accessibility");
  }

  if (!CGPreflightScreenCaptureAccess()) {
    CGRequestScreenCaptureAccess();
    missing.emplace_back("Screen Recording");
  }

  // The hotkeys and F12 are watched with a keyboard event tap.
  if (!CGPreflightListenEventAccess()) {
    CGRequestListenEventAccess();
    missing.emplace_back("Input Monitoring");
  }

  const auto microphone = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];

  if (microphone == AVAuthorizationStatusNotDetermined) {
    [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL) {}];
  }

  if (microphone != AVAuthorizationStatusAuthorized) missing.emplace_back("Microphone");

  return missing;
}

}  // namespace computer_use
