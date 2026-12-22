# The utilities of ui.css are promised

The pages skill told every page to lay itself out with the classes of `/cf/v1/ui.css`, while
`docs/THEMES.md` promised them only as the look of `@cf/ui`'s components. A page written as told could
break in any release. It is settled the skill's way: a page without them has to bring its own
Tailwind, and the pages people already have are written with them.

- **What is promised** is the list in `docs/THEMES.md`, "Classes a page can rely on": layout, spacing,
  sizes, radii, type roles, and the colour classes of the variables that are promised already. It is
  what `pageSafelist` puts in the sheet whether or not the app uses it, so it costs no bytes.
- **What is not**: the other classes that `@cf/ui`'s components happen to bring, and the classes of
  internal names (`bg-card`, `bg-cf-sidebar`).
- `internal/pagelib/promised_classes_test.go` expands the list from the document and looks up each
  class in the sheet that is built in, so neither can lose one alone.
