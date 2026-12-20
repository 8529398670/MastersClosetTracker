package main

import (
	bytes "bytes"
	os "os"
	filepath "path/filepath"
	slices "slices"
	testing "testing"

	ticket "github.com/8529398670/MastersClosetTracker/cmd/printer/ticket"
)

// Prints through Windows itself, into a file.
func TestSpool( t *testing.T ) {
	const printer = "Microsoft Print to PDF"
	names , err := printers()
	if err != nil { t.Fatal( err ) }
	if slices.Contains( names , printer ) == false { t.Skip( "this computer does not have " + printer ) }
	path := filepath.Join( t.TempDir() , "ticket.pdf" )
	if keep := os.Getenv( "CLOSET_TICKET" ); keep != "" { path = keep }
	each := ticket.Ticket{ Family: "Family Size ( 2 )" , Total: "Total ( 12 )" , Each: "Per Person :" , Items: []ticket.Item{ { Text: "( 6 ) Clothing Items" } } , Name: "Testina Sample" , Barcode: "abC-9" , Pass: "https://example.org/#abC-9" }
	on , err := spool( printer , path , 4 , 6 , []ticket.Ticket{ each , each } )
	if err != nil { t.Fatal( err ) }
	content , err := os.ReadFile( path )
	if err != nil || bytes.HasPrefix( content , []byte( "%PDF" ) ) == false { t.Errorf( "%d bytes, %v" , len( content ) , err ) }
	t.Logf( "paper %.2fx%.2f, %d bytes" , on.Width , on.Height , len( content ) )
	if _ , err = spool( "No such printer" , path , 4 , 6 , []ticket.Ticket{ each } ); err == nil { t.Error( "printed on a printer there is not" ) }
}
