package operation

import "testing"

func TestFailureSummary(t *testing.T) {
	tests := []struct{ name, out, want string }{
		{"rejected push", "To /tmp/origin.git\n ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs to '/tmp/origin.git'\nhint: Updates were rejected\n", "[rejected] main -> main (fetch first)"},
		{"fatal wins over hint", "hint: Diverging branches can't be fast-forwarded\nfatal: Not possible to fast-forward, aborting.\n", "Not possible to fast-forward, aborting."},
		{"error line", "error: cannot pull with rebase: You have unstaged changes.\nerror: Please commit or stash them.\n", "cannot pull with rebase: You have unstaged changes."},
		{"gh last line", "Warning: 1 uncommitted change\nno pull requests found for branch \"x\"\n", "no pull requests found for branch \"x\""},
		{"skips trailing hints", "something broke\nhint: try again\n", "something broke"},
		{"carriage returns", "Counting objects: 50%\rCounting objects: 100%\rfatal: unable to access\n", "unable to access"},
		{"empty", "", "failed"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := failureSummary(tt.out); got != tt.want {
				t.Errorf("failureSummary = %q, want %q", got, tt.want)
			}
		})
	}
}
