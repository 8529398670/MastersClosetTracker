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
