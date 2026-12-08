{
  "targets": [{
    "target_name": "window_move",
    "sources": ["window.mm"],
    "defines": ["NAPI_VERSION=8"],
    "xcode_settings": {"CLANG_ENABLE_OBJC_ARC": "YES", "CLANG_CXX_LANGUAGE_STANDARD": "c++17"},
    "link_settings": {"libraries": ["-framework Cocoa"]}
  }]
}
