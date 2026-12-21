//go:build !windows

package main

import (
	testing "testing"

	dnsmessage "golang.org/x/net/dns/dnsmessage"
)

func TestFindAnswer( t *testing.T ) {
	printer , machine := dnsmessage.MustNewName( "Back Room Labels._ipps._tcp.local." ) , dnsmessage.MustNewName( "labels.local." )
	head := func( name dnsmessage.Name ) ( made dnsmessage.ResourceHeader ) {
		made = dnsmessage.ResourceHeader{ Name: name , Class: dnsmessage.ClassINET }
		return
	}
	answer := dnsmessage.Message{ Header: dnsmessage.Header{ Response: true } , Answers: []dnsmessage.Resource{
		{ Header: head( printer ) , Body: &dnsmessage.SRVResource{ Port: 8443 , Target: machine } },
		{ Header: head( printer ) , Body: &dnsmessage.TXTResource{ TXT: []string{ "txtvers=1" , "rp=ipp/labels" } } },
	} , Additionals: []dnsmessage.Resource{ { Header: head( machine ) , Body: &dnsmessage.AResource{ A: [ 4 ]byte{ 192 , 0 , 2 , 7 } } } } }
	content , err := answer.Pack()
	if err != nil { t.Fatal( err ) }
	if host , port , path := findAnswer( content , "back room labels._ipps._tcp.local." ); host != "192.0.2.7" || port != 8443 || path != "ipp/labels" { t.Errorf( "%s %d %s" , host , port , path ) }
	if _ , port , _ := findAnswer( content , "Other._ipps._tcp.local." ); port != 0 { t.Error( "another printer's answer was taken" ) }
	if _ , port , _ := findAnswer( content[ :20 ] , printer.String() ); port != 0 { t.Error( "half an answer was taken" ) }
}

// A network printer is known by the uuid it announces, and a USB one by its
// serial number, whatever either is called.
func TestSerialIn( t *testing.T ) {
	cases := map[string]string{
		"dnssd://_4BARCODE_4B_2054N._ipps._tcp.local./?uuid=E3248000-80CE-11DB-8000-B4220076EEDC": "uuid:e3248000-80ce-11db-8000-b4220076eedc",
		"usb://4BARCODE/4B-2054N?serial=2054N00123": "serial:2054N00123",
		"ipp://localhost:8631/ipp/print": "",
		"socket://192.0.2.9": "",
	}
	for address , want := range cases {
		if got := serialIn( address ); got != want { t.Errorf( "%s: %q, want %q" , address , got , want ) }
	}
}

func TestCupsFax( t *testing.T ) {
	enum := func( kind uint32 ) string { return string( []byte{ byte( kind >> 24 ) , byte( kind >> 16 ) , byte( kind >> 8 ) , byte( kind ) } ) }
	if cupsFax( enum( 2363396 ) ) == false { t.Error( "a fax queue was taken for a printer" ) }
	if cupsFax( enum( 69242972 ) ) { t.Error( "a printer was taken for a fax queue" ) }
}
