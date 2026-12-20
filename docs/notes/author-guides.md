# What page authors are told (2026-12-20)

Findings of people and of Claude writing pages by the guides. What was wrong was mostly a
sentence, an error or a check that was true of one kind of page and said of all.

- **Kinds of page.** An ordinary HTML page (`/cf/v1/bridge.js`, in a frame), a self-contained one
  (`<!-- cf:artifact v1 -->`, a view of its own), a plugin's page without a backend (the same view)
  and one with a backend. The guides now say which of them a rule is of.
- **Static checks** (`view.inline`, `view.open.page`): a self-contained page is no longer told to
  load `/cf/` files, which it cannot. It is told of what it really lacks: `cf.run` and the rest of
  the bridge, TSX scripts, and the stylesheet's own address.
- **A literal action** in `cf.invoke`, `cfView.invoke` or `view.invoke` is checked against the
  declared ones, with its arguments (`commands_view_inline_actions.go`). Only literals: a name or
  an object that the page makes is not guessed at.
- **page.check** renders a self-contained page as one: `page-self-check.md`.
- **verbs.md** writes the call in every row. Claude greps that file for a verb, and saw the row
  without the heading that said `cf.invoke` or `cf.run`. `TestRenderPagesSkill` holds each row to it.
- **How long a click counts** in plugin and self-contained pages was said to be 5 s, which is the
  rule of a page in a frame. That it was good for one action only, and that a page of a plugin with
  a backend had no reads, watches or actions, has changed since: `backend-pages.md`.
- **The model after `request()`** travels on another stream than the reply and can come just after
  it. Said in `pages.md`, not changed: a page that draws from `subscribe` shows it as it comes.
