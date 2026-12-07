#import <Cocoa/Cocoa.h>
#import <objc/runtime.h>
#include <node_api.h>
#include <cstring>

static char controllerKey;
static IMP originalZoom;

static bool sameSize(NSRect a, NSRect b) {
  return fabs(a.size.width - b.size.width) < 1 &&
         fabs(a.size.height - b.size.height) < 1;
}

static bool sameFrame(NSRect a, NSRect b) {
  return fabs(a.origin.x - b.origin.x) < 1 &&
         fabs(a.origin.y - b.origin.y) < 1 &&
         sameSize(a, b);
}

static NSScreen *screenForWindow(NSWindow *window) {
  NSScreen *best = window.screen ?: NSScreen.mainScreen;
  CGFloat largest = -1;
  for (NSScreen *screen in NSScreen.screens) {
    NSRect overlap = NSIntersectionRect(window.frame, screen.frame);
    CGFloat area = overlap.size.width * overlap.size.height;
    if (area > largest) {
      largest = area;
      best = screen;
    }
  }
  return best;
}

static NSRect fitFrame(NSRect frame, NSRect area) {
  frame.size.width = MIN(frame.size.width, area.size.width);
  frame.size.height = MIN(frame.size.height, area.size.height);
  frame.origin.x = MAX(area.origin.x, MIN(frame.origin.x, NSMaxX(area) - frame.size.width));
  frame.origin.y = MAX(area.origin.y, MIN(frame.origin.y, NSMaxY(area) - frame.size.height));
  return frame;
}

// 只维护普通窗口的还原位置；全屏、最小化及系统按钮继续由 AppKit 处理。
@interface SolveMateWindowController : NSObject
@property NSRect normalFrame;
@property NSRect zoomFrame;
@property BOOL zooming;
- (void)rememberNormalFrame:(NSNotification *)notification;
- (void)rememberUserResize:(NSNotification *)notification;
@end

@implementation SolveMateWindowController
- (void)rememberNormalFrame:(NSNotification *)notification {
  NSWindow *window = notification.object;
  if (NSIsEmptyRect(self.zoomFrame)) self.normalFrame = window.frame;
}
- (void)rememberUserResize:(NSNotification *)notification {
  NSWindow *window = notification.object;
  // 用户手动调整宽高后结束放大状态；跨屏时系统自动缩小窗口不会触发此通知。
  if (!self.zooming && !(window.styleMask & NSWindowStyleMaskFullScreen)) {
    self.normalFrame = window.frame;
    self.zoomFrame = NSZeroRect;
  }
}
- (void)dealloc {
  [NSNotificationCenter.defaultCenter removeObserver:self];
}
@end

static void zoomWindow(id receiver, SEL selector, id sender) {
  NSWindow *window = receiver;
  SolveMateWindowController *controller = objc_getAssociatedObject(window, &controllerKey);
  if (!controller) {
    ((void (*)(id, SEL, id))originalZoom)(receiver, selector, sender);
    return;
  }
  if (controller.zooming || (window.styleMask & NSWindowStyleMaskFullScreen)) return;
  NSRect area = screenForWindow(window).visibleFrame;
  NSRect target;
  if (sameFrame(window.frame, controller.zoomFrame) || sameFrame(window.frame, area)) {
    target = fitFrame(controller.normalFrame, area);
    // 初次打开就占满工作区时，系统没有普通窗口尺寸，使用应用的初始尺寸。
    if (sameFrame(target, area)) {
      target.size = NSMakeSize(MIN(1280, area.size.width), MIN(760, area.size.height));
      target.origin = NSMakePoint(NSMidX(area) - target.size.width / 2,
                                  NSMidY(area) - target.size.height / 2);
    }
  } else {
    // 放大状态随窗口跨屏保留，系统因小屏调整尺寸不能覆盖普通窗口尺寸。
    if (NSIsEmptyRect(controller.zoomFrame)) controller.normalFrame = window.frame;
    target = area;
  }
  if ([window.delegate respondsToSelector:@selector(windowShouldZoom:toFrame:)] &&
      ![window.delegate windowShouldZoom:window toFrame:target]) return;
  controller.zooming = YES;
  controller.zoomFrame = sameFrame(target, area) ? area : NSZeroRect;
  // 不调用 AppKit 的 zoom:，避免它使用跨屏前缓存的 user frame；动画仍由 AppKit 执行。
  [window setFrame:target display:YES animate:YES];
  controller.zooming = NO;
}

static NSWindow *getWindow(napi_env env, napi_callback_info info) {
  size_t count = 1;
  napi_value argument;
  void *data = nullptr;
  size_t length = 0;
  bool isBuffer = false;
  napi_get_cb_info(env, info, &count, &argument, nullptr, nullptr);
  if (count != 1 || napi_is_buffer(env, argument, &isBuffer) != napi_ok || !isBuffer ||
      napi_get_buffer_info(env, argument, &data, &length) != napi_ok || length != sizeof(void *)) {
    napi_throw_type_error(env, nullptr, "Expected a native window handle.");
    return nil;
  }
  if (!NSThread.isMainThread) {
    napi_throw_error(env, nullptr, "Native windows must be accessed on the main thread.");
    return nil;
  }
  void *pointer;
  std::memcpy(&pointer, data, sizeof(pointer));
  NSView *view = (__bridge NSView *)pointer;
  if (!view.window) napi_throw_error(env, nullptr, "The native window is unavailable.");
  return view.window;
}

static napi_value attach(napi_env env, napi_callback_info info) {
  NSWindow *window = getWindow(env, info);
  if (!window) return nullptr;
  if (!objc_getAssociatedObject(window, &controllerKey)) {
    // 在 Electron 的窗口类上安装一次入口，未挂载控制器的其他窗口沿用原实现。
    // 保留窗口现有的 KVO 动态子类，不能用 object_setClass 替换实例类型。
    Class type = NSClassFromString(@"ElectronNSWindow");
    if (!type || ![window isKindOfClass:type]) {
      napi_throw_error(env, nullptr, "Unsupported native window class.");
      return nullptr;
    }
    if (!originalZoom) {
      Method method = class_getInstanceMethod(type, @selector(zoom:));
      originalZoom = method_getImplementation(method);
      class_replaceMethod(type, @selector(zoom:), (IMP)zoomWindow, method_getTypeEncoding(method));
    }
    SolveMateWindowController *controller = [SolveMateWindowController new];
    controller.normalFrame = window.frame;
    objc_setAssociatedObject(window, &controllerKey, controller, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    [NSNotificationCenter.defaultCenter addObserver:controller
        selector:@selector(rememberNormalFrame:) name:NSWindowWillEnterFullScreenNotification object:window];
    [NSNotificationCenter.defaultCenter addObserver:controller
        selector:@selector(rememberNormalFrame:) name:NSWindowWillMiniaturizeNotification object:window];
    [NSNotificationCenter.defaultCenter addObserver:controller
        selector:@selector(rememberUserResize:) name:NSWindowDidEndLiveResizeNotification object:window];
  }
  napi_value result;
  napi_get_undefined(env, &result);
  return result;
}

static napi_value normalSize(napi_env env, napi_callback_info info) {
  NSWindow *window = getWindow(env, info);
  if (!window) return nullptr;
  SolveMateWindowController *controller = objc_getAssociatedObject(window, &controllerKey);
  NSRect frame = window.frame;
  if (controller && (window.miniaturized || (window.styleMask & NSWindowStyleMaskFullScreen) ||
                     !NSIsEmptyRect(controller.zoomFrame))) frame = controller.normalFrame;
  napi_value result, width, height;
  napi_create_object(env, &result);
  napi_create_int32(env, (int32_t)round(frame.size.width), &width);
  napi_create_int32(env, (int32_t)round(frame.size.height), &height);
  napi_set_named_property(env, result, "width", width);
  napi_set_named_property(env, result, "height", height);
  return result;
}

static napi_value initialize(napi_env env, napi_value exports) {
  napi_property_descriptor methods[] = {
    {"attach", nullptr, attach, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"normalSize", nullptr, normalSize, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, 2, methods);
  return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, initialize)
