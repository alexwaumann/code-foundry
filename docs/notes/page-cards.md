# Page cards

A file-backed Page uses one button in the conversation. Older items fall back
to the filename and a generic icon. The path is available on hover. Open
keeps the dedicated viewer and its existing consent and navigation behavior.
Fileless reply visuals are unchanged.

    code-foundry view.inline report.html --title 'Release health' --icon activity --description 'Error rates by version'

For a static thumbnail, pipe a base64 PNG into the same command with
`--thumbnail -`. The thread stores up to 96 KiB of decoded PNG, up to 1024 px
per side. Prefer a landscape crop. The card needs no Page load or grant.
A reused item keeps omitted metadata. An explicit icon without a new
thumbnail clears the old preview. New shows get independent metadata.
