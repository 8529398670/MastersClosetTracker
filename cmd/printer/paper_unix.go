//go:build !windows

package main

import (
	url "net/url"
	os "os"
	strings "strings"
	sync "sync"
)

// askReady asks a network printer what paper is in it.
const askReady = `{
	OPERATION Get-Printer-Attributes
	GROUP operation-attributes-tag
	ATTR charset attributes-charset utf-8
	ATTR naturalLanguage attributes-natural-language en
	ATTR uri printer-uri $uri
	ATTR keyword requested-attributes media-ready
	DISPLAY media-ready
}
`

// found keeps where a printer answers, by the address the system has for it:
// looking for one takes seconds.
var found sync.Map

// loaded is the paper in a printer, or nothing when it does not say: one on a
// cable, switched off, or too old to know. It then gets the size asked for.
func loaded( printer string ) ( ready []paper ) {
	output , err := run( "lpstat" , "-v" , printer )
	if err != nil { return }
	_ , address , _ := strings.Cut( string( output ) , ": " )
	address , _ , _ = strings.Cut( strings.TrimSpace( address ) , "\n" )
	place := address
	if known , ok := found.Load( address ); ok {
		place = known.(string)
	} else if name , ok := strings.CutPrefix( address , "dnssd://" ); ok {
		name , _ , _ = strings.Cut( name , "/" )
		name , err = url.PathUnescape( name )
		if err != nil || strings.Contains( name , "._ipp" ) == false { return }
		output , _ = run( "ippfind" , name , "-T" , "3" , "--print" )
		place , _ , _ = strings.Cut( string( output ) , "\n" )
	}
	if strings.HasPrefix( place , "ipp://" ) == false && strings.HasPrefix( place , "ipps://" ) == false { return }
	file , err := os.CreateTemp( "" , "closet-paper-*.test" )
	if err != nil { return }
	defer os.Remove( file.Name() )
	_ , err = file.WriteString( askReady )
	if closed := file.Close(); err != nil || closed != nil { return }
	answer , err := run( "ipptool" , "-T" , "3" , "-c" , place , file.Name() )
	if err != nil {
		found.Delete( address )
		return
	}
	found.Store( address , place )
	ready = papers( strings.ReplaceAll( strings.ReplaceAll( string( answer ) , "\"" , "" ) , "\n" , "," ) )
	return
}
