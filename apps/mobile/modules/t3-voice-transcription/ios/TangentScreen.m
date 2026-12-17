// Tangent(FORK-LIVE-001). ScreenCaptureKit feeds the same WebRTC sender as the
// camera. No extension, microphone tap, file, JavaScript frames or second call.
#import <Foundation/Foundation.h>
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 270000 && !TARGET_OS_SIMULATOR
#import <React/RCTBridgeModule.h>
#import <React/RCTInvalidating.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <WebRTC/RTCCVPixelBuffer.h>
#if __has_include(<react-native-webrtc/WebRTCModule+RTCMediaStream.h>)
#import <react-native-webrtc/RTCMediaStreamTrack+React.h>
#import <react-native-webrtc/TrackCapturerEventsEmitter.h>
#import <react-native-webrtc/WebRTCModule+RTCMediaStream.h>
#else
#import <react_native_webrtc/RTCMediaStreamTrack+React.h>
#import <react_native_webrtc/TrackCapturerEventsEmitter.h>
#import <react_native_webrtc/WebRTCModule+RTCMediaStream.h>
#endif

// Picker and stream state are confined to the main queue. WebRTC owns this
// controller through the track, including while permission is still pending.
API_AVAILABLE(ios(27.0))
@interface TangentDisplay : CaptureController <SCContentSharingPickerObserver, SCStreamOutput, SCStreamDelegate>
@property(nonatomic, strong) RTCVideoSource *source;
@property(nonatomic, strong) RTCVideoCapturer *capturer;
@property(nonatomic, strong) SCContentSharingPicker *picker;
@property(nonatomic, strong) SCStream *stream;
@property(nonatomic, copy) RCTPromiseResolveBlock resolve;
@property(nonatomic, copy) RCTPromiseRejectBlock reject;
@property(nonatomic) BOOL closed;
@property(nonatomic) NSTimeInterval lastFrame;
@end

@implementation TangentDisplay

- (void)finish:(NSError *)error {
  if (self.closed) return;
  self.closed = YES;
  [self.picker removeObserver:self];
  self.picker.active = NO;
  self.picker = nil;
  [self.stream stopCaptureWithCompletionHandler:nil];
  self.stream = nil;
  if (self.resolve) {
    if (error) self.reject(@"E_DISPLAY", @"Screen sharing couldn’t start.", error);
    else self.resolve(@NO);
    self.resolve = nil;
    self.reject = nil;
  } else {
    [self.eventsDelegate capturerDidEnd:self.capturer];
  }
  self.source = nil;
}

// Called on the WebRTC worker queue for both stop() and release().
- (void)stopCapture {
  dispatch_async(dispatch_get_main_queue(), ^{ [self finish:nil]; });
}

- (void)choose:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  if (self.closed || self.picker || SCContentSharingPicker.sharedPicker.isActive) {
    reject(@"E_DISPLAY", @"The screen picker is unavailable.", nil);
    return;
  }
  self.resolve = resolve;
  self.reject = reject;
  self.picker = SCContentSharingPicker.sharedPicker;
  // A fresh configuration leaves the system mic and camera controls off.
  self.picker.defaultConfiguration = [SCContentSharingPickerConfiguration new];
  [self.picker addObserver:self];
  self.picker.active = YES;
  [self.picker present];
  [self watchForFirstFrame:NO];
}

// The user's time in the picker never consumes the stream startup budget.
- (void)watchForFirstFrame:(BOOL)selected {
  __weak TangentDisplay *pending = self;
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (selected ? 12 : 60) * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
    TangentDisplay *display = pending;
    if (!display.resolve || (display.stream != nil) != selected) return;
    [display finish:selected ? [NSError errorWithDomain:@"TangentScreen" code:2 userInfo:nil] : nil];
  });
}

- (void)contentSharingPicker:(SCContentSharingPicker *)picker didCancelForStream:(SCStream *)stream {
  dispatch_async(dispatch_get_main_queue(), ^{
    if (picker == self.picker && !self.stream) [self finish:nil];
  });
}

- (void)contentSharingPickerStartDidFailWithError:(NSError *)error {
  dispatch_async(dispatch_get_main_queue(), ^{ [self finish:error]; });
}

- (void)contentSharingPicker:(SCContentSharingPicker *)picker
         didUpdateWithFilter:(SCContentFilter *)filter forStream:(SCStream *)existing {
  dispatch_async(dispatch_get_main_queue(), ^{
    if (picker != self.picker || self.closed || self.stream || existing) return;
    SCStreamConfiguration *config = [SCStreamConfiguration new];
    config.capturesAudio = NO;
    SCStream *stream = [[SCStream alloc] initWithFilter:filter configuration:config delegate:self];
    self.stream = stream;
    [self watchForFirstFrame:YES];
    NSError *error = nil;
    if (![stream addStreamOutput:self type:SCStreamOutputTypeScreen
              sampleHandlerQueue:dispatch_get_main_queue() error:&error]) {
      [self finish:error];
      return;
    }
    [stream startCaptureWithCompletionHandler:^(NSError *failure) {
      dispatch_async(dispatch_get_main_queue(), ^{
        if (self.stream != stream) [stream stopCaptureWithCompletionHandler:nil];
        else if (failure) [self finish:failure];
      });
    }];
  });
}

- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
  dispatch_async(dispatch_get_main_queue(), ^{
    if (self.stream == stream) [self finish:error];
  });
}

- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sample
        ofType:(SCStreamOutputType)type {
  if (self.stream != stream || type != SCStreamOutputTypeScreen || !CMSampleBufferIsValid(sample)) return;
  NSArray *attachments = (__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(sample, NO);
  NSNumber *status = attachments.firstObject[SCStreamFrameInfoStatus];
  if (status && status.integerValue != SCFrameStatusComplete && status.integerValue != SCFrameStatusStarted) {
    if (status.integerValue == SCFrameStatusStopped || status.integerValue == SCFrameStatusBlank) [self finish:nil];
    return;
  }
  CVPixelBufferRef pixel = CMSampleBufferGetImageBuffer(sample);
  if (!pixel) return;
  NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
  if (now - self.lastFrame < 1.0 / 10) return;
  self.lastFrame = now;
  if (![RTCCVPixelBuffer.supportedPixelFormats containsObject:@(CVPixelBufferGetPixelFormatType(pixel))]) {
    [self finish:[NSError errorWithDomain:@"TangentScreen" code:1 userInfo:nil]];
    return;
  }
  // Preserve the whole display on rotation. WebRTC scales this native buffer.
  int width = (int)CVPixelBufferGetWidth(pixel), height = (int)CVPixelBufferGetHeight(pixel);
  if (!width || !height) return;
  const double scale = MIN(1.0, 1280.0 / MAX(width, height));
  RTCCVPixelBuffer *buffer = [[RTCCVPixelBuffer alloc] initWithPixelBuffer:pixel
      adaptedWidth:(int)(width * scale) & ~1 adaptedHeight:(int)(height * scale) & ~1
      cropWidth:width cropHeight:height cropX:0 cropY:0];
  RTCVideoFrame *frame = [[RTCVideoFrame alloc] initWithBuffer:buffer rotation:RTCVideoRotation_0
      timeStampNs:(int64_t)(now * NSEC_PER_SEC)];
  [self.source capturer:self.capturer didCaptureVideoFrame:frame];
  // A registered track alone doesn't prove that the user consented or that
  // the system produced video. Resolve only once actual pixels arrive.
  if (self.resolve) {
    self.resolve(@YES);
    self.resolve = nil;
    self.reject = nil;
  }
}
@end

// Keep integration with react-native-webrtc in this adapter. Its native
// track registry is private to the bridge instance and runs on workerQueue.
@interface TangentScreen : NSObject <RCTBridgeModule, RCTInvalidating>
@property(atomic, weak) CaptureController *current;
@end

@implementation TangentScreen
RCT_EXPORT_MODULE(TangentScreen)
@synthesize moduleRegistry = _moduleRegistry;
+ (BOOL)requiresMainQueueSetup { return NO; }

- (NSDictionary *)constantsToExport {
  if (@available(iOS 27.0, *)) {
    NSArray *modes = [NSBundle.mainBundle objectForInfoDictionaryKey:@"UIBackgroundModes"];
    return @{@"supported": @([modes containsObject:@"screen-capture"])};
  }
  return @{@"supported": @NO};
}

- (void)invalidate {
  [self.current stopCapture];
}

RCT_EXPORT_METHOD(prepare:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  WebRTCModule *rtc = (WebRTCModule *)[self.moduleRegistry moduleForName:"WebRTCModule"];
  if (!rtc || ![self.constantsToExport[@"supported"] boolValue]) {
    reject(@"E_DISPLAY", @"Screen sharing is unavailable on this phone.", nil);
    return;
  }
  dispatch_async(rtc.workerQueue, ^{
    if (@available(iOS 27.0, *)) {
      NSString *key = NSUUID.UUID.UUIDString;
      TangentDisplay *display = [TangentDisplay new];
      display.deviceId = @"screen";
      display.source = [rtc.peerConnectionFactory videoSourceForScreenCast:YES];
      display.capturer = [[RTCVideoCapturer alloc] initWithDelegate:display.source];
      display.eventsDelegate = [[TrackCapturerEventsEmitter alloc] initWith:key webRTCModule:rtc];
      RTCVideoTrack *track = [rtc.peerConnectionFactory videoTrackWithSource:display.source trackId:key];
      track.captureController = display;
      self.current = display;
      NSArray *info = [rtc createMediaStream:@[track]];
      resolve(@{@"streamId": info[0], @"streamReactTag": info[0], @"tracks": info[1]});
    } else {
      reject(@"E_DISPLAY", @"Screen sharing requires iOS 27.", nil);
    }
  });
}

RCT_EXPORT_METHOD(present:(NSString *)trackId resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
  WebRTCModule *rtc = (WebRTCModule *)[self.moduleRegistry moduleForName:"WebRTCModule"];
  if (!rtc) return resolve(@NO);
  dispatch_async(rtc.workerQueue, ^{
    CaptureController *controller = rtc.localTracks[trackId].captureController;
    dispatch_async(dispatch_get_main_queue(), ^{
      if (@available(iOS 27.0, *)) {
        if (controller == self.current && [controller isKindOfClass:TangentDisplay.class]) {
          [(TangentDisplay *)controller choose:resolve reject:reject];
          return;
        }
      }
      resolve(@NO);
    });
  });
}
@end
#endif
