//go:build darwin

package backend

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework AppKit

#import <AppKit/AppKit.h>

// applyAppearance 在主线程设置 NSApp 及其所有窗口的 appearance。
//   appearance == nil → 移除覆盖，跟随系统偏好
//   appearance != nil → 强制指定外观（Aqua/DarkAqua）
//
// 必须在 main thread 执行（NSApp/NSWindow 的 UI 操作要求），
// 调用方需自行 dispatch_async 到 main queue。
static void applyAppearance(NSAppearance *appearance) {
    // 窗口级：影响标题栏底色、红绿灯按钮样式、窗口边框
    for (NSWindow *win in [NSApp windows]) {
        [win setAppearance:appearance];
    }
    // 应用级兜底：影响菜单栏弹出项、新开窗口的默认外观
    [NSApp setAppearance:appearance];
}

// setDockBadge 主线程设置 dock 图标角标；NULL/空串清除角标。
static void setDockBadge(const char* label) {
    NSString *l = (label == NULL || *label == '\0') ? nil : [NSString stringWithUTF8String:label];
    dispatch_async(dispatch_get_main_queue(), ^{
        NSDockTile *tile = [[NSApplication sharedApplication] dockTile];
        tile.badgeLabel = l;  // nil 即清除
    });
}

// setWindowAppearance 派发到主线程设置原生窗口外观。
//   mode: "light" → NSAppearanceNameAqua（标准浅色）
//        "dark"  → NSAppearanceNameDarkAqua（标准深色）
//        其他/空  → nil，移除覆盖，跟随系统偏好
//
// Wails 绑定方法运行在 Go goroutine（非主线程），
// 直接操作 NSApp/NSWindow 会触发 Cocoa 异常，
// 因此必须 dispatch_async 到 main queue。
static void setWindowAppearance(const char* mode) {
    if (mode == NULL) return;
    NSString *m = [NSString stringWithUTF8String:mode];
    NSAppearance *appearance = nil;
    if ([m isEqualToString:@"dark"]) {
        if (@available(macOS 10.14, *)) {
            appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
        }
    } else if ([m isEqualToString:@"light"]) {
        appearance = [NSAppearance appearanceNamed:NSAppearanceNameAqua];
    }
    // system/未知: appearance 保持 nil

    NSAppearance *captured = [appearance retain];  // 跨 block 保留
    dispatch_async(dispatch_get_main_queue(), ^{
        applyAppearance(captured);
        [captured release];
    });
}

// systemPrefersDark 系统当前是否为深色外观：AppleInterfaceStyle 为 Dark 即是，浅色时没有这个键。
// 只看系统设置，和本应用有没有用 setWindowAppearance 覆盖过外观无关。
// 返回 int 而非 ObjC BOOL：darwin/arm64 下 BOOL 是 _Bool，darwin/amd64 下是 signed char，
// 统一返回 int 避免 universal 构建在 amd64 上报 C.BOOL 不能转 bool。
static int systemPrefersDark(void) {
    NSString *style = [[NSUserDefaults standardUserDefaults] stringForKey:@"AppleInterfaceStyle"];
    return (style != nil && [style isEqualToString:@"Dark"]) ? 1 : 0;
}
*/
import "C"

import "unsafe"

// SetWindowAppearance 设置 macOS 原生窗口外观（仅 darwin 生效）。
//
// mode 取值：
//   - "light"：标准浅色外观（NSAppearanceNameAqua）
//   - "dark"：标准深色外观（NSAppearanceNameDarkAqua）
//   - "system"（或任何其他值）：移除覆盖，跟随系统偏好
//
// 内部通过 dispatch_async 派发到主线程执行，安全可在任意 goroutine 调用。
// 非 darwin 平台此函数为空实现（见 window_appearance_other.go）。
func SetWindowAppearance(mode string) {
	cMode := C.CString(mode)
	defer C.free(unsafe.Pointer(cMode))
	C.setWindowAppearance(cMode)
}

// SystemPrefersDark 系统当前是否为深色外观（仅 darwin 能查到，其他平台恒为 false）。
// 启动早期解析「跟随系统」的主题要用：那时前端还没起来，也没有现成的 effectiveAppearance 可读
func SystemPrefersDark() bool {
	return C.systemPrefersDark() != 0
}

// setDockBadgeDarwin 设置/清除 dock 角标（运行中查询数；空串清除）。
func setDockBadgeDarwin(label string) {
	cLabel := C.CString(label)
	defer C.free(unsafe.Pointer(cLabel))
	C.setDockBadge(cLabel)
}
