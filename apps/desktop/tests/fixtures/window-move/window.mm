#import <Cocoa/Cocoa.h>
#import <objc/message.h>
#include <node_api.h>
#include <cstring>

// 只声明生产控制器已有的方法。测试事件作为参数传入，不向系统派发鼠标事件。
@interface NSObject (SolveMatePolicyTest)
+ (id)policyForWindow:(NSWindow *)window;
- (void)beginResizeForWindow:(NSWindow *)window event:(NSEvent *)event;
@end

static napi_value undefined(napi_env env) {
  napi_value result;
  napi_get_undefined(env, &result);
  return result;
}

static NSWindow *getWindow(napi_env env, napi_value handle) {
  void *bytes = nullptr;
  size_t length = 0;
  bool buffer = false;
  if (napi_is_buffer(env, handle, &buffer) != napi_ok || !buffer ||
      napi_get_buffer_info(env, handle, &bytes, &length) != napi_ok || length != sizeof(void *)) {
    napi_throw_type_error(env, nullptr, "Expected a native window handle.");
    return nil;
  }
  void *pointer;
  std::memcpy(&pointer, bytes, sizeof(pointer));
  NSWindow *window = ((__bridge NSView *)pointer).window;
  if (!window || !NSThread.isMainThread) {
    napi_throw_error(env, nullptr, "The native window must be available on the main thread.");
    return nil;
  }
  return window;
}

// 经过 AppKit 拖动结束时使用的入口，覆盖 Electron 曾丢弃坐标的调用路径。
static napi_value postMove(napi_env env, napi_callback_info info) {
  size_t count = 2;
  napi_value args[2];
  napi_get_cb_info(env, info, &count, args, nullptr, nullptr);
  if (count != 2) {
    napi_throw_type_error(env, nullptr, "Expected a window and target bounds.");
    return nullptr;
  }
  NSWindow *window = getWindow(env, args[0]);
  if (!window) return nullptr;
  double values[4];
  const char *keys[] = {"x", "y", "width", "height"};
  for (int i = 0; i < 4; i++) {
    napi_value value;
    if (napi_get_named_property(env, args[1], keys[i], &value) != napi_ok ||
        napi_get_value_double(env, value, &values[i]) != napi_ok || !isfinite(values[i])) {
      napi_throw_type_error(env, nullptr, "Expected numeric target bounds.");
      return nullptr;
    }
  }
  SEL selector = NSSelectorFromString(@"_setFrameAfterMove:");
  if (![window respondsToSelector:selector]) {
    napi_throw_error(env, nullptr, "AppKit post-move callback is unavailable on this system.");
    return nullptr;
  }
  NSRect frame = NSMakeRect(values[0], NSHeight(NSScreen.screens.firstObject.frame) - values[1] - values[3], values[2], values[3]);
  ((void (*)(id, SEL, NSRect))objc_msgSend)(window, selector, frame);
  return undefined(env);
}

// 实际 AppKit 缩放入口；不把 JS maximize() 等同于标题栏操作。
static napi_value zoom(napi_env env, napi_callback_info info) {
  size_t count = 1;
  napi_value argument;
  napi_get_cb_info(env, info, &count, &argument, nullptr, nullptr);
  if (count != 1) {
    napi_throw_type_error(env, nullptr, "Expected a native window handle.");
    return nullptr;
  }
  NSWindow *window = getWindow(env, argument);
  if (!window) return nullptr;
  [window performZoom:nil];
  return undefined(env);
}

// 验证普通尺寸的写入条件。NSEvent 仅用作方法输入，不发送或移动真实鼠标。
static napi_value resize(napi_env env, napi_callback_info info) {
  size_t count = 2;
  napi_value args[2];
  napi_get_cb_info(env, info, &count, args, nullptr, nullptr);
  char source[16];
  size_t length;
  if (count != 2 || napi_get_value_string_utf8(env, args[1], source, sizeof(source), &length) != napi_ok ||
      (std::strcmp(source, "edge") && std::strcmp(source, "titlebar") && std::strcmp(source, "system"))) {
    napi_throw_type_error(env, nullptr, "Expected a window and resize source.");
    return nullptr;
  }
  NSWindow *window = getWindow(env, args[0]);
  if (!window) return nullptr;
  id policy = [NSClassFromString(@"SolveMateRestorePolicy") policyForWindow:window];
  if (!policy) {
    napi_throw_error(env, nullptr, "Attach the production restore policy before testing resize sources.");
    return nullptr;
  }
  NSEvent *event = nil;
  if (std::strcmp(source, "system")) {
    NSPoint location = !std::strcmp(source, "edge")
        ? NSMakePoint(NSWidth(window.frame) - 1, NSHeight(window.frame) / 2)
        : NSMakePoint(NSWidth(window.frame) / 2, NSHeight(window.frame) - 18);
    event = [NSEvent mouseEventWithType:NSEventTypeLeftMouseDown location:location
        modifierFlags:0 timestamp:0 windowNumber:window.windowNumber context:nil
        eventNumber:0 clickCount:1 pressure:1];
  }
  [policy beginResizeForWindow:window event:event];
  NSRect frame = window.frame;
  frame.size = NSMakeSize(1100, 700);
  [window setFrame:frame display:YES];
  [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidEndLiveResizeNotification object:window];
  return undefined(env);
}

static napi_value initialize(napi_env env, napi_value exports) {
  napi_property_descriptor methods[] = {
    {"postMove", nullptr, postMove, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"zoom", nullptr, zoom, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"resize", nullptr, resize, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, 3, methods);
  return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, initialize)
