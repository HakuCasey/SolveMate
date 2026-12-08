#import <Cocoa/Cocoa.h>
#import <objc/runtime.h>
#include <node_api.h>
#include <cstring>

static char policyKey;
static IMP originalZoom;

static NSScreen *currentScreen(NSWindow *window) {
  NSScreen *best = window.screen ?: NSScreen.mainScreen;
  CGFloat largest = -1;
  for (NSScreen *screen in NSScreen.screens) {
    NSRect overlap = NSIntersectionRect(window.frame, screen.frame);
    CGFloat area = NSWidth(overlap) * NSHeight(overlap);
    if (area > largest) { largest = area; best = screen; }
  }
  return best;
}
static NSNumber *screenNumber(NSScreen *screen) {
  return screen.deviceDescription[@"NSScreenNumber"];
}

// preferredFrame 只保存用户的普通尺寸；跨屏自动压缩、放大和全屏不写入它。
@interface SolveMateRestorePolicy : NSObject
@property NSRect preferredFrame;
@property (strong) NSNumber *normalScreen;
@property NSSize minimumSize;
@property BOOL enlarged;
@property BOOL zooming;
@property BOOL userResizing;
+ (instancetype)policyForWindow:(NSWindow *)window;
- (NSRect)restoreFrameOnScreen:(NSScreen *)screen;
- (void)applyFrame:(NSRect)frame toWindow:(NSWindow *)window enlarged:(BOOL)enlarged animate:(BOOL)animate;
- (void)beginResizeForWindow:(NSWindow *)window event:(NSEvent *)event;
@end

@implementation SolveMateRestorePolicy
+ (instancetype)policyForWindow:(NSWindow *)window {
  return objc_getAssociatedObject(window, &policyKey);
}
- (NSRect)restoreFrameOnScreen:(NSScreen *)screen {
  // 留出边界，防止放不下的普通窗口被压成另一个满屏窗口。
  NSRect area = NSInsetRect(screen.visibleFrame, 16, 16);
  NSRect frame = self.preferredFrame;
  if (NSWidth(frame) > NSWidth(area) || NSHeight(frame) > NSHeight(area)) {
    // 超出当前屏幕时恢复成明显的普通窗口，避免只差一圈细边仍近似满屏。
    area = NSInsetRect(screen.visibleFrame, NSWidth(screen.visibleFrame) * 0.075,
                       NSHeight(screen.visibleFrame) * 0.075);
  }
  CGFloat scale = MIN(1, MIN(NSWidth(area) / NSWidth(frame), NSHeight(area) / NSHeight(frame)));
  frame.size = NSMakeSize(floor(NSWidth(frame) * scale), floor(NSHeight(frame) * scale));
  if (![self.normalScreen isEqual:screenNumber(screen)]) {
    frame.origin = NSMakePoint(floor(NSMidX(area) - NSWidth(frame) / 2),
                               floor(NSMidY(area) - NSHeight(frame) / 2));
  }
  frame.origin.x = MAX(NSMinX(area), MIN(frame.origin.x, NSMaxX(area) - NSWidth(frame)));
  frame.origin.y = MAX(NSMinY(area), MIN(frame.origin.y, NSMaxY(area) - NSHeight(frame)));
  return frame;
}
- (void)applyFrame:(NSRect)frame toWindow:(NSWindow *)window enlarged:(BOOL)enlarged animate:(BOOL)animate {
  self.zooming = YES;
  self.enlarged = enlarged;
  self.userResizing = NO;
  window.minSize = NSMakeSize(MIN(self.minimumSize.width, NSWidth(frame)),
                              MIN(self.minimumSize.height, NSHeight(frame)));
  [window setFrame:frame display:YES animate:animate];
  if (!enlarged) {
    NSRect preferred = self.preferredFrame;
    preferred.origin = frame.origin;
    self.preferredFrame = preferred;
    self.normalScreen = screenNumber(currentScreen(window));
  }
  self.zooming = NO;
}
- (void)leftFullScreen:(NSNotification *)notification {
  NSWindow *window = notification.object;
  // 全屏结束后与普通还原共用目标尺寸，不再恢复成进入全屏前的满屏窗口。
  [self applyFrame:[self restoreFrameOnScreen:currentScreen(window)]
         toWindow:window enlarged:NO animate:NO];
}
- (void)moved:(NSNotification *)notification {
  NSWindow *window = notification.object;
  if (!self.enlarged && !self.zooming &&
      !(window.styleMask & NSWindowStyleMaskFullScreen)) {
    NSRect frame = self.preferredFrame;
    frame.origin = window.frame.origin;
    self.preferredFrame = frame;
    self.normalScreen = screenNumber(currentScreen(window));
  }
}
- (void)beginResize:(NSNotification *)notification {
  [self beginResizeForWindow:notification.object event:NSApp.currentEvent];
}
- (void)beginResizeForWindow:(NSWindow *)window event:(NSEvent *)event {
  // 全屏动画也会发送 live-resize 通知。只有从窗口边缘开始的鼠标操作
  // 才代表用户调整普通尺寸；标题栏拖动造成的系统压缩不属于此操作。
  NSPoint point = event ? event.locationInWindow : NSZeroPoint;
  BOOL mouseResize = event.window == window &&
      (event.type == NSEventTypeLeftMouseDown || event.type == NSEventTypeLeftMouseDragged) &&
      (point.x <= 8 || point.x >= NSWidth(window.frame) - 8 ||
       point.y <= 8 || point.y >= NSHeight(window.frame) - 8);
  self.userResizing = mouseResize && !self.zooming &&
      !(window.styleMask & NSWindowStyleMaskFullScreen);
}
- (void)endResize:(NSNotification *)notification {
  NSWindow *window = notification.object;
  if (self.userResizing && !self.zooming &&
      !(window.styleMask & NSWindowStyleMaskFullScreen)) {
    self.preferredFrame = window.frame;
    self.normalScreen = screenNumber(currentScreen(window));
    self.enlarged = NO;
  }
  self.userResizing = NO;
}
- (void)dealloc { [NSNotificationCenter.defaultCenter removeObserver:self]; }
@end

static void zoomWindow(id receiver, SEL selector, id sender) {
  NSWindow *window = receiver;
  SolveMateRestorePolicy *policy = [SolveMateRestorePolicy policyForWindow:window];
  if (!policy) {
    ((void (*)(id, SEL, id))originalZoom)(receiver, selector, sender);
    return;
  }
  if (policy.zooming) return;
  if (window.styleMask & NSWindowStyleMaskFullScreen) {
    [window toggleFullScreen:sender];
    return;
  }
  NSScreen *screen = currentScreen(window);
  BOOL restore = policy.enlarged || window.zoomed;
  NSRect target = restore ? [policy restoreFrameOnScreen:screen] : screen.visibleFrame;
  if ([window.delegate respondsToSelector:@selector(windowShouldZoom:toFrame:)] &&
      ![window.delegate windowShouldZoom:window toFrame:target]) return;

  [policy applyFrame:target toWindow:window enlarged:!restore animate:YES];
  // 本次缩放由控制器发起并完成，让原有代理结束缩放并发送 Electron 窗口事件。
  if ([window.delegate respondsToSelector:@selector(windowDidEndLiveResize:)]) {
    [window.delegate windowDidEndLiveResize:[NSNotification
        notificationWithName:NSWindowDidEndLiveResizeNotification object:window]];
  }
}

static NSWindow *getWindow(napi_env env, napi_value argument) {
  void *bytes = nullptr; size_t length = 0; bool buffer = false;
  if (napi_is_buffer(env, argument, &buffer) != napi_ok || !buffer ||
      napi_get_buffer_info(env, argument, &bytes, &length) != napi_ok || length != sizeof(void *)) {
    napi_throw_type_error(env, nullptr, "Expected a native window handle."); return nil;
  }
  if (!NSThread.isMainThread) {
    napi_throw_error(env, nullptr, "Native windows must be accessed on the main thread."); return nil;
  }
  void *pointer; std::memcpy(&pointer, bytes, sizeof(pointer));
  NSWindow *window = ((__bridge NSView *)pointer).window;
  if (!window) napi_throw_error(env, nullptr, "The native window is unavailable.");
  return window;
}
static napi_value attach(napi_env env, napi_callback_info info) {
  size_t count = 2; napi_value args[2];
  napi_get_cb_info(env, info, &count, args, nullptr, nullptr);
  if (count != 2) { napi_throw_type_error(env, nullptr, "Expected a window and preferred size."); return nullptr; }
  NSWindow *window = getWindow(env, args[0]);
  if (!window) return nullptr;
  double width, height; napi_value value;
  if (napi_get_named_property(env, args[1], "width", &value) != napi_ok ||
      napi_get_value_double(env, value, &width) != napi_ok ||
      napi_get_named_property(env, args[1], "height", &value) != napi_ok ||
      napi_get_value_double(env, value, &height) != napi_ok ||
      !isfinite(width) || !isfinite(height) || width <= 0 || height <= 0) {
    napi_throw_type_error(env, nullptr, "Expected a valid preferred size."); return nullptr;
  }
  if (![SolveMateRestorePolicy policyForWindow:window]) {
    Class type = NSClassFromString(@"ElectronNSWindow");
    if (!type || ![window isKindOfClass:type]) {
      napi_throw_error(env, nullptr, "Unsupported native window class."); return nullptr;
    }
    if (!originalZoom) {
      Method method = class_getInstanceMethod(type, @selector(zoom:));
      originalZoom = method_getImplementation(method);
      // 保留 Electron/KVO 的实例类型；仅挂载窗口使用本策略，其他窗口走原实现。
      class_replaceMethod(type, @selector(zoom:), (IMP)zoomWindow, method_getTypeEncoding(method));
    }
    SolveMateRestorePolicy *policy = [SolveMateRestorePolicy new];
    policy.preferredFrame = NSMakeRect(window.frame.origin.x, window.frame.origin.y, width, height);
    policy.normalScreen = screenNumber(currentScreen(window));
    policy.minimumSize = window.minSize;
    objc_setAssociatedObject(window, &policyKey, policy, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    [center addObserver:policy selector:@selector(moved:) name:NSWindowDidMoveNotification object:window];
    [center addObserver:policy selector:@selector(beginResize:) name:NSWindowWillStartLiveResizeNotification object:window];
    [center addObserver:policy selector:@selector(endResize:) name:NSWindowDidEndLiveResizeNotification object:window];
    [center addObserver:policy selector:@selector(leftFullScreen:) name:NSWindowDidExitFullScreenNotification object:window];
    // 首次显示也使用同一还原规则，旧屏的大尺寸不能让小屏启动时占满工作区。
    [policy applyFrame:[policy restoreFrameOnScreen:currentScreen(window)]
             toWindow:window enlarged:NO animate:NO];
  }
  napi_value result; napi_get_undefined(env, &result); return result;
}
static napi_value normalSize(napi_env env, napi_callback_info info) {
  size_t count = 1; napi_value argument;
  napi_get_cb_info(env, info, &count, &argument, nullptr, nullptr);
  if (count != 1) { napi_throw_type_error(env, nullptr, "Expected a window."); return nullptr; }
  NSWindow *window = getWindow(env, argument);
  if (!window) return nullptr;
  SolveMateRestorePolicy *policy = [SolveMateRestorePolicy policyForWindow:window];
  NSSize size = policy ? policy.preferredFrame.size : window.frame.size;
  napi_value result, value; napi_create_object(env, &result);
  napi_create_int32(env, (int32_t)round(size.width), &value); napi_set_named_property(env, result, "width", value);
  napi_create_int32(env, (int32_t)round(size.height), &value); napi_set_named_property(env, result, "height", value);
  return result;
}
static napi_value initialize(napi_env env, napi_value exports) {
  napi_property_descriptor methods[] = {
    {"attach", nullptr, attach, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"normalSize", nullptr, normalSize, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, 2, methods); return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, initialize)
