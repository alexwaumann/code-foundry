# Checklist

A standalone tab with no host permissions or build step. Link it from this folder.

```sh
code-foundry plugin dev "$PWD" --watch --follow=false
code-foundry plugin checklist show review
```

Change the rows in `ui/index.html`. Give each checkbox a distinct, stable
value. The script saves only those values as preferences. The CSS uses the
app's theme variables and wraps into two columns when space permits.

With the app open, write a visual review to a new folder.

```sh
code-foundry plugin surface checklist review --design ./review-images
```

Compare the four PNGs and inspect the overflow measurements in `report.json`.
Tab through the boxes, use Space to toggle one, close and reopen the tab, and
confirm the choice survived. Reset clears the list and focuses its first step.
