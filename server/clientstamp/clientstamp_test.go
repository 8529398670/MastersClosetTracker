package clientstamp

import (
	bytes "bytes"
	testing "testing"
)

func TestAStampReadsBack( t *testing.T ) {
	program := []byte( "\x7fELF a program" )
	stamped , err := Write( program , Stamp{ Closet: "https://closet.example.org" , Enroll: "id.secret" } )
	if err != nil { t.Fatal( err ) }
	back , stamp , found := Split( stamped )
	if !found || stamp.Closet != "https://closet.example.org" || stamp.Enroll != "id.secret" || !bytes.Equal( back , program ) { t.Fatalf( "%v %+v %q" , found , stamp , back ) }
	if _ , err = Write( stamped , Stamp{} ); err == nil { t.Fatal( "stamped twice" ) }
}

func TestAnUnstampedProgramHasNone( t *testing.T ) {
	for _ , file := range [][]byte{ nil , []byte( Magic ) , []byte( "program" ) , append( []byte( "x\xff\xff\xff\x7f" ) , Magic... ) } {
		if program , _ , found := Split( file ); found || !bytes.Equal( program , file ) { t.Fatalf( "%q: found one" , file ) }
	}
}
