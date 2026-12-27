package cleanup

import "testing"

func checkPass(t *testing.T, pass func(string) string, want map[string]string, same []string) {
	t.Helper()
	for text, w := range want {
		if got := pass(text); got != w {
			t.Errorf("%q became %q, want %q", text, got, w)
		}
	}
	for _, text := range same {
		if got := pass(text); got != text {
			t.Errorf("%q became %q", text, got)
		}
	}
}

func TestHalfEmails(t *testing.T) {
	checkPass(t, joinHalfEmails, map[string]string{
		"Alex.smith at example.com":                                                    "alex.smith@example.com",
		"Send it to First.Last at Gmail.com.":                                          "Send it to first.last@gmail.com.",
		"Copy (alex.j.smith at mail.company.co.uk), please.":                           "Copy (alex.j.smith@mail.company.co.uk), please.",
		"Reach J.Doe at acme.org or alex.m at northwind.io.":                           "Reach j.doe@acme.org or alex.m@northwind.io.",
		"Email first.last at example dot com and first.last at example dot co dot uk.": "Email first.last@example.com and first.last@example.co.uk.",
	}, []string{
		"Let's meet at noon.", "Look at file.rs", "Look at example.com", "Check billing.ts at github.com",
		"Read README.md at example.org", "Compare example.com at acme.io", "Upgrade v2.1 at example.com",
		"Meet at 10 a.m. at example.com", "Check https://alex.smith at example.com", "Email alex.smith at example.com/docs",
		"Alex.smith\nat example.com", "Alex.smith. At example.com", "Alex.smith at file.rs",
	})
}

func TestHandlesFollowTheName(t *testing.T) {
	checkPass(t, alignHandles, map[string]string{
		"Hi Elena Morales, I sent the summary to elena.morals@example.com today.":      "Hi Elena Morales, I sent the summary to elena.morales@example.com today.",
		"Ask Jonah Lindqvist at jonah.lindquist@acme.org for the staging credentials.": "Ask Jonah Lindqvist at jonah.lindqvist@acme.org for the staging credentials.",
		"Hi Clara Lindholm,\n\nPlease copy clara.lindhom@company.io on the thread.":    "Hi Clara Lindholm,\n\nPlease copy clara.lindholm@company.io on the thread.",
		"Elena Morales's address is Elena.Morals@example.com":                          "Elena Morales's address is Elena.Morales@example.com",
	}, []string{
		"Email Elena Morales at elena.m@example.com.", "Email elena.morals@example.com directly.",
		"Email Marco Morales at elena.morals@example.com.", "CC Elena Morales and Elena Morals at elena.morals@example.com.",
		"CC Elena Morales and Elena Morates at elena.morames@example.com.",
	})
}

func TestFileNamesAndVersions(t *testing.T) {
	checkPass(t, func(text string) string { return joinFileNames(text, Terms{}) }, map[string]string{
		"v two dot one": "v2.1", "v2 dot 1": "v2.1", "version 2 dot 1": "version 2.1", "Version two dot one.": "Version 2.1.",
		"v 1 dot 2 dot 3": "v1.2.3", "v twenty-four dot zero": "v24.0",
		"Ship (V twenty four dot zero dot one), please.": "Ship (V24.0.1), please.",
		"main dot rs": "main.rs", "index dot tsx": "index.tsx", "package dot json": "package.json",
		"Cargo dot lock": "Cargo.lock", "readme dot md": "readme.md",
		"Edit `src/rune_hud dot wgsl`, model dot gguf, and types dot d dot ts.": "Edit `src/rune_hud.wgsl`, model.gguf, and types.d.ts.",
		"Check vocabulary dot h and\n  vocabulary dot cpp.":                     "Check vocabulary.h and\n  vocabulary.cpp.",
	}, []string{
		"put a dot on it", "connect the dots", "go to work", "at dot com", "send it to user at dot com",
		"hit the dot go button", "see a red dot c on the chart", "section two dot one of the doc",
		"version two of the roadmap", "v two dot com", "notes dot in the folder", "look dot at that", "file dot to send",
		"docs dot rs dot io", "dot", "v two  dot one",
	})
}
