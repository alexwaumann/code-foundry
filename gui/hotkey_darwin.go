package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework AppKit -framework Carbon
#import <AppKit/AppKit.h>
#include <Carbon/Carbon.h>
#include <stdint.h>

// cfHotKeyEvent is Go's (hotkey_export_darwin.go): the hot key went down or came up, at ns on
// CLOCK_UPTIME_RAW, the clock of the hold key's tap.
extern void cfHotKeyEvent(int down, uint64_t ns);

static EventHotKeyRef cfHotKey;

static OSStatus cfHotKeyHandler(EventHandlerCallRef next, EventRef event, void* data) {
	cfHotKeyEvent(GetEventKind(event) == kEventHotKeyPressed ? 1 : 0, (uint64_t)(GetEventTime(event) * 1e9));
	return noErr;
}

static void cfHotKeyClear(void) {
	if (cfHotKey != NULL) UnregisterEventHotKey(cfHotKey);
	cfHotKey = NULL;
}

// Main thread only.
static int cfAppActive(void) { return [NSApp isActive] ? 1 : 0; }

// cfHotKeySet makes key with modifiers the app's one system hot key, in place of the last. It
// needs no grant, no other app gets the key while it is set, and nothing waits on this process for
// any other key, unlike an active event tap. The result is an OSStatus. Main thread only.
static OSStatus cfHotKeySet(uint32_t key, uint32_t modifiers) {
	static EventHandlerRef handler;
	if (handler == NULL) {
		EventTypeSpec kinds[] = {{kEventClassKeyboard, kEventHotKeyPressed}, {kEventClassKeyboard, kEventHotKeyReleased}};
		OSStatus err = InstallEventHandler(GetEventDispatcherTarget(), cfHotKeyHandler, 2, kinds, NULL, &handler);
		if (err != noErr) return err;
	}
	cfHotKeyClear();
	EventHotKeyID name = {'cfpl', 1};
	return RegisterEventHotKey(key, modifiers, name, GetEventDispatcherTarget(), 0, &cfHotKey);
}
*/
import "C"

import (
	"fmt"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// hotKeyEvents is who hears the hot key. The callback comes on the main thread.
var hotKeyEvents atomic.Pointer[func(down bool, at time.Duration)]

// macHotKeys is hotKeys on macOS.
type macHotKeys struct{}

func (macHotKeys) listen(fn func(down bool, at time.Duration)) { hotKeyEvents.Store(&fn) }

func (macHotKeys) set(h hotKey) error {
	var status C.OSStatus
	application.InvokeSync(func() { status = C.cfHotKeySet(C.uint32_t(h.Key), C.uint32_t(h.Modifiers)) })
	if status != 0 {
		return fmt.Errorf("RegisterEventHotKey: %d", int(status))
	}
	return nil
}

func (macHotKeys) clear() { application.InvokeSync(func() { C.cfHotKeyClear() }) }

// appIsActive reports whether Code Foundry is the active app.
func appIsActive() bool {
	var active bool
	application.InvokeSync(func() { active = C.cfAppActive() != 0 })
	return active
}
