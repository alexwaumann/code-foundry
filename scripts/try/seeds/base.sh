# base: in every try. Names the window's space after the try, so that its window is told apart
# from the app's at a glance.
once() {
	cf space rename --name "Try: $name" >/dev/null
}
