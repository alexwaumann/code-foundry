# prs: pull requests in every state on the stand-in GitHub: yours ready to merge, failing,
# draft, with changes asked for and a conflict, merged and closed; one where kim asks for your
# review; one in sample/docs. Needs the projects seed's branches.
# needs: projects
once() {
	github prs <<'JSON'
{
  "viewer": {"login": "octocat", "name": "Sample User"},
  "reviewers": ["kim", "ari"],
  "repos": [{"slug": "sample/app"}, {"slug": "sample/docs"}],
  "pulls": [
    {"repo": "sample/app", "number": 142, "title": "Keep the sidebar's filter across a restart", "head": "feat/sidebar-filter",
     "review": "approved", "ago": "2h", "size": [214, 37, 9], "comments": 2,
     "body": "The sidebar's filter now survives a restart.\n\n- [x] Store the filter\n- [ ] Clear it on archive"},
    {"repo": "sample/app", "number": 143, "title": "Fix the resize of a pane after zoom", "head": "fix/pane-resize",
     "checks": "failing", "ago": "5h", "size": [12, 4, 1]},
    {"repo": "sample/app", "number": 144, "title": "Show the plugin's name on its dialogs", "head": "feat/dialog-name",
     "state": "draft", "checks": "pending", "ago": "30m", "size": [88, 10, 3]},
    {"repo": "sample/app", "number": 145, "title": "A first-run guide", "head": "feat/onboarding",
     "review": "changes", "conflicts": true, "ago": "1d", "size": [340, 12, 7], "comments": 5},
    {"repo": "sample/app", "number": 146, "title": "Skip the flaky test until it is fixed", "head": "fix/flaky-test",
     "author": "kim", "requested": ["octocat"], "ago": "3h", "size": [3, 1, 1]},
    {"repo": "sample/app", "number": 140, "title": "Faster start", "head": "perf/start", "state": "merged", "review": "approved", "ago": "2d"},
    {"repo": "sample/app", "number": 139, "title": "An idea that did not work", "head": "try/idea", "state": "closed", "ago": "4d"},
    {"repo": "sample/docs", "number": 57, "title": "Explain how dialogs take the keyboard", "head": "docs/dialogs",
     "review": "approved", "ago": "3d", "size": [40, 2, 1]}
  ]
}
JSON
}
