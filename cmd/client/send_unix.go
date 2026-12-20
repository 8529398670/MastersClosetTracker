//go:build !windows

package main

import (
	errors "errors"
	fmt "fmt"
	user "os/user"

	ticket "github.com/8529398670/MastersClosetTracker/cmd/client/ticket"
)

// printers are this computer's printers, as CUPS knows them.
func printers() ( list []printer , err error ) {
	asked := []attribute{ { ippKeyword , "requested-attributes" , "printer-name" } }
	for _ , more := range []string{ "printer-uuid" , "device-uri" , "printer-make-and-model" } { asked = append( asked , attribute{ ippKeyword , "" , more } ) }
	groups , err := ippAsk( cups , "http://localhost/" , ippRequest( ippGetPrinters , asked , nil , nil ) )
	// There are none at all.
	if errors.Is( err , errNotFound ) { return nil , nil }
	if err != nil { return }
	usual := ""
	if answer , failed := ippAsk( cups , "http://localhost/" , ippRequest( ippGetDefault , []attribute{ { ippKeyword , "requested-attributes" , "printer-name" } } , nil , nil ) ); failed == nil && len( values( answer , "printer-name" ) ) > 0 { usual = values( answer , "printer-name" )[ 0 ] }
	first := func( group map[string][]string , name string ) ( value string ) {
		if len( group[ name ] ) > 0 { value = group[ name ][ 0 ] }
		return
	}
	// The first group is about the answer itself.
	for _ , group := range groups {
		name := first( group , "printer-name" )
		if name == "" { continue }
		each := printer{ Name: name , Model: first( group , "printer-make-and-model" ) , Default: name == usual }
		for _ , id := range []string{ first( group , "printer-uuid" ) , first( group , "device-uri" ) } {
			if id != "" { each.ids = append( each.ids , id ) }
		}
		list = append( list , each )
	}
	list = withPins( list )
	return
}

// send prints tickets through CUPS, which has the printer's driver.
func send( printer string , speed int , width float64 , height float64 , tickets []ticket.Ticket ) ( on paper , err error ) {
	on = choose( loaded( printer ) , width , height )
	content , err := ticket.PDF( width , height , on.Width , on.Height , tickets )
	if err != nil { return }
	about := []attribute{ { ippURI , "printer-uri" , queueURI( printer ) } }
	if me , unknown := user.Current(); unknown == nil { about = append( about , attribute{ ippName , "requesting-user-name" , me.Username } ) }
	address := "http://localhost" + queuePath( printer )
	// A ticket that is stuck must not hold up the next one.
	_ , _ = ippAsk( cups , address , ippRequest( ippCancelMyJobs , about , nil , nil ) )
	about = append( about , attribute{ ippName , "job-name" , "Closet ticket" } , attribute{ ippMimeType , "document-format" , "application/pdf" } )
	// Other paper than the ticket's is named, and the page is already its size.
	job := []attribute{ { ippName , "PrintSpeed" , fmt.Sprint( speed ) } , { ippBoolean , "fit-to-page" , "\x01" } }
	if on.Name != "" { job[ 1 ] = attribute{ ippKeyword , "media" , on.Name } }
	_ , err = ippAsk( cups , address , ippRequest( ippPrintJob , about , job , content ) )
	return
}
