//go:build !windows

package main

import (
	errors "errors"
	fmt "fmt"
	user "os/user"
	slices "slices"

	ticket "github.com/8529398670/MastersClosetTracker/cmd/printer/ticket"
)

// printers are the names of this computer's printers.
func printers() ( names []string , err error ) {
	groups , err := ippAsk( cups , "http://localhost/" , ippRequest( ippGetPrinters , []attribute{ { ippKeyword , "requested-attributes" , "printer-name" } } , nil , nil ) )
	// There are none at all.
	if errors.Is( err , errNotFound ) { err = nil }
	names = values( groups , "printer-name" )
	slices.Sort( names )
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
