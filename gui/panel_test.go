package main

import "testing"

func TestPanelScreenAt(t *testing.T) {
	primary := panelScreen{Frame: panelRect{0, 0, 1512, 982}}
	right := panelScreen{Frame: panelRect{1512, 0, 1920, 1080}}
	above := panelScreen{Frame: panelRect{0, 982, 1512, 900}}
	screens := []panelScreen{primary, right, above}
	tests := []struct {
		name string
		x, y float64
		want panelScreen
	}{
		{"on the primary", 100, 100, primary},
		{"on the right", 2000, 500, right},
		{"the top row of the right screen", 2000, 1080, right},
		{"the left column of the right screen", 1512, 100, right},
		{"the screen above", 100, 1500, above},
		{"on no screen: the primary", 5000, 5000, primary},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := panelScreenAt(screens, tt.x, tt.y); got != tt.want {
				t.Errorf("screen %+v, want %+v", got, tt.want)
			}
		})
	}
}
