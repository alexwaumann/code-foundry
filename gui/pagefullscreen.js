// The body of an async function that the window runs in a page's isolated world when the app is
// to show something over the page in full screen (pageview_darwin.m's endFullscreen:). It leaves
// as Escape does, through WebKit's exit, which puts the view back in the app's window before it
// says that the page is out. The isolated world has the document's exitFullscreen as WebKit
// made it, whatever the page has put in its own.
//
// exitFullscreen leaves only the top element when one in full screen is inside another, so it
// goes on until none is left. An element of a frame, of any origin, leaves with the top
// document's. The bound is for a page that puts its element back in full screen at once.
for (let n = 0; document.fullscreenElement && n < 8; n++) await document.exitFullscreen();
