package main

import (
	testing "testing"
	time "time"
)

// The key goes after the closet's idle time, or once no page is open.
func TestHeldLocksByItself( t *testing.T ) {
	start := time.Now()
	for _ , each := range []struct {
		about      string
		used , seen time.Duration
		kept       bool
	}{
		{ "in use" , 0 , 0 , true },
		{ "a page open, not used for a while" , 29 * time.Minute , 30 * time.Second , true },
		{ "not used for the idle time" , 31 * time.Minute , 30 * time.Second , false },
		{ "no page open" , time.Minute , 3 * time.Minute , false },
	} {
		holding := &held{ token: "e2eedb-ck.test" , texts: map[string]string{ "sealed": "opened" } , used: start.Add( -each.used ) , seen: start.Add( -each.seen ) }
		holding.expire( start )
		if ( holding.token != "" ) != each.kept || ( holding.texts != nil ) != each.kept { t.Errorf( "%s: kept %v" , each.about , holding.token != "" ) }
	}
}
