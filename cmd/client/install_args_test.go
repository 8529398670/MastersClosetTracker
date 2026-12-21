package main

import (
	testing "testing"
)

func TestInstallArgs( t *testing.T ) {
	addresses , key , err := installArgs( []string{ "--key" , "e2eedb-ck.AbC_-9" } )
	if err != nil || len( addresses ) != 0 || key != "e2eedb-ck.AbC_-9" {
		t.Fatalf( "key alone: %v %q %v" , addresses , key , err )
	}
	addresses , key , err = installArgs( []string{ "https://closet.example.org" , "--key" , "e2eedb-ck.x" } )
	if err != nil || len( addresses ) != 1 || key != "e2eedb-ck.x" {
		t.Fatalf( "address and key: %v %q %v" , addresses , key , err )
	}
	for _ , bad := range [][]string{ { "--key" } , { "--key" , "not-a-key" } , { "--key" , "e2eedb-ck.a&b" } , { "--key" , "e2eedb-ck.a#b" } } {
		if _ , _ , err = installArgs( bad ); err == nil { t.Fatalf( "%v was taken" , bad ) }
	}
}
