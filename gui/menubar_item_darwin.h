#include <stdbool.h>

// The menu bar item (menubar_item_darwin.m). Everything here is for the main thread.

// cfMenuBarItemShow shows the item, making it the first time from the template image in icon, or
// hides it.
void cfMenuBarItemShow(bool on, const void* icon, int length);

// What cfMenuBarAdd may say of an item.
enum { cfMenuItemDisabled = 1, cfMenuItemChecked = 2, cfMenuItemSubmenu = 4 };

// cfMenuBarAdd adds an item to menu and returns its submenu, NULL unless it was asked for one. A
// NULL title is a separator. picked gives the tag back.
void* cfMenuBarAdd(void* menu, const char* title, const char* key, unsigned long modifiers, int flags, long tag);
