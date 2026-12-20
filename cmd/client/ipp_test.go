//go:build !windows

package main

import (
	reflect "reflect"
	testing "testing"
)

func TestAnswer( t *testing.T ) {
	// A request has the same form as an answer, with the operation where the
	// status is.
	content := ippRequest( 0x0406 , []attribute{ { ippKeyword , "media-ready" , "one" } , { ippKeyword , "" , "two" } } , []attribute{ { ippBoolean , "fit-to-page" , "\x01" } } , []byte( "%PDF" ) )
	status , groups , err := ippAnswer( content )
	if err != nil || status != 0x0406 || len( groups ) != 2 { t.Fatalf( "%04x, %v, %v" , status , groups , err ) }
	if ready := groups[ 0 ][ "media-ready" ]; reflect.DeepEqual( ready , []string{ "one" , "two" } ) == false { t.Errorf( "%q" , ready ) }
	if groups[ 1 ][ "fit-to-page" ][ 0 ] != "\x01" { t.Errorf( "%q" , groups[ 1 ] ) }
	for size := range len( content ) - len( "%PDF" ) {
		if _ , _ , err = ippAnswer( content[ :size ] ); err == nil { t.Errorf( "cut off at %d, and taken" , size ) }
	}
}
