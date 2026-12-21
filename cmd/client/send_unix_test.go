//go:build !windows

package main

import (
	testing "testing"
)

// Each ticket gets its own sheet, on any paper.
func TestJobSettings( t *testing.T ) {
	for _ , on := range []paper{ { Width: 4 , Height: 6 } , { Name: "na_letter_8.5x11in" , Width: 8.5 , Height: 11 } } {
		has := map[string]attribute{}
		for _ , each := range jobSettings( 4 , on ) { has[ each.name ] = each }
		if has[ "sides" ] != ( attribute{ ippKeyword , "sides" , "one-sided" } ) { t.Errorf( "sides: %v" , has[ "sides" ] ) }
		if has[ "number-up" ] != ( attribute{ ippInteger , "number-up" , "\x00\x00\x00\x01" } ) { t.Errorf( "number-up: %v" , has[ "number-up" ] ) }
		if has[ "media" ].value != on.Name { t.Errorf( "media: %v" , has[ "media" ] ) }
	}
}
