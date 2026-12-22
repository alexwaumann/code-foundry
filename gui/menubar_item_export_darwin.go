package main

/*
#include <stdlib.h>
#include "menubar_item_darwin.h"
*/
import "C"

import (
	"sync/atomic"
	"unsafe"
)

// theBarMenu is the menu that menubar_item_darwin.m asks for. All of these come on the main thread.
var theBarMenu atomic.Pointer[barMenu]

// cfMenuBarFill puts the items in the empty menu, which is about to open.
//
//export cfMenuBarFill
func cfMenuBarFill(menu unsafe.Pointer) {
	if m := theBarMenu.Load(); m != nil {
		m.fill(menu, m.build())
	}
}

//export cfMenuBarOpened
func cfMenuBarOpened(open C.int) {
	if m := theBarMenu.Load(); m != nil {
		m.opened(open != 0)
	}
}

//export cfMenuBarPicked
func cfMenuBarPicked(tag C.long) {
	if m := theBarMenu.Load(); m != nil {
		m.picked(int(tag))
	}
}

func (m *barMenu) fill(menu unsafe.Pointer, items []menuItem) {
	for _, item := range items {
		if item.separator {
			C.cfMenuBarAdd(menu, nil, nil, 0, 0, 0)
			continue
		}
		m.add(menu, item)
	}
}

func (m *barMenu) add(menu unsafe.Pointer, item menuItem) {
	var flags C.int
	if item.disabled {
		flags |= C.cfMenuItemDisabled
	}
	if item.checked {
		flags |= C.cfMenuItemChecked
	}
	if len(item.submenu) > 0 {
		flags |= C.cfMenuItemSubmenu
	}
	key, modifiers := menuKeyEquivalent(item.chord)
	cTitle, cKey := C.CString(item.title), C.CString(key)
	defer C.free(unsafe.Pointer(cTitle))
	defer C.free(unsafe.Pointer(cKey))
	if sub := C.cfMenuBarAdd(menu, cTitle, cKey, C.ulong(modifiers), flags, C.long(m.number(item.do))); sub != nil {
		m.fill(sub, item.submenu)
	}
}
