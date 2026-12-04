package main

import "testing"

func TestButtonCenterY(t *testing.T) {
	tests := []struct {
		zoom int
		want float64
	}{
		{100, 26},
		{90, 23.4},
		{125, 32.5},
		{150, 39},
		{200, 52},
	}
	for _, tt := range tests {
		if got := buttonCenterY(tt.zoom); got < tt.want-1e-9 || got > tt.want+1e-9 {
			t.Errorf("buttonCenterY(%d) = %v, want %v", tt.zoom, got, tt.want)
		}
	}
}
