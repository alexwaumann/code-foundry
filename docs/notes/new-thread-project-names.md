# New thread uses project names

The composer and the ⌘N picker use the names-only design from sketch A.
The switcher keeps its chevron and current selection check. Picker rows keep
their paths, workspace members and shortcuts. Move thread keeps its badges.

Under No project, recent names are buttons separated by muted middle dots.
Each dot belongs to the following button’s layout group and stays outside
its accessible name. The hidden width probe measures those same groups so
the last name and its dot disappear together when space runs out.

With the mock projects all three names fit in a 480 px pane. The WebKit
test also shrinks the line just below its measured width, checks truncation
at 120 px, then restores it to check that all three names return.
