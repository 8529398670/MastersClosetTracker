package main

import (
	binary "encoding/binary"
	xml "encoding/xml"
	io "io"
	strings "strings"
	testing "testing"
	utf16 "unicode/utf16"
)

// The task is UTF-16 with its mark, and a folder's & is escaped.
func TestTaskText( t *testing.T ) {
	content , err := taskText( `C:\Users\A & B` , "S-1-5-21-1" )
	if err != nil { t.Fatal( err ) }
	if len( content ) % 2 != 0 || content[ 0 ] != 0xff || content[ 1 ] != 0xfe { t.Fatal( "not UTF-16 with its mark" ) }
	units := []uint16{}
	for at := 2; at < len( content ); at += 2 { units = append( units , binary.LittleEndian.Uint16( content[ at: ] ) ) }
	var read struct {
		Account string `xml:"Principals>Principal>UserId"`
		Command string `xml:"Actions>Exec>Command"`
	}
	decoder := xml.NewDecoder( strings.NewReader( string( utf16.Decode( units ) ) ) )
	decoder.CharsetReader = func( _ string , input io.Reader ) ( io.Reader , error ) { return input , nil }
	if err = decoder.Decode( &read ); err != nil { t.Fatal( err ) }
	if read.Account != "S-1-5-21-1" || read.Command != `C:\Users\A & B\closet.exe` { t.Errorf( "read %+v" , read ) }
}
