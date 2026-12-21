package main

import (
	strings "strings"
	testing "testing"
)

// systemd reads \ " % and $ in a path as its own.
func TestUnitQuotesThePath( t *testing.T ) {
	text := unitText( `/home/a "b" 100%/$c` )
	if want := `ExecStart="/home/a \"b\" 100%%/$$c/closet" serve` + "\n"; strings.Contains( text , want ) == false { t.Errorf( "no %q in\n%s" , want , text ) }
}
