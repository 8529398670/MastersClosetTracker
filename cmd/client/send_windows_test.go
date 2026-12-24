package main

import (
	bytes "bytes"
	binary "encoding/binary"
	image "image"
	png "image/png"
	os "os"
	filepath "path/filepath"
	testing "testing"

	ticket "github.com/8529398670/MastersClosetTracker/cmd/client/ticket"
)

// Prints through Windows itself, into a file.
func TestSpool( t *testing.T ) {
	const printer = "Microsoft Print to PDF"
	list , err := printers()
	if err != nil { t.Fatal( err ) }
	if _ , ok := pinnedIn( list , printer ); ok == false { t.Skip( "this computer does not have " + printer ) }
	path := filepath.Join( t.TempDir() , "ticket.pdf" )
	if keep := os.Getenv( "CLOSET_TICKET" ); keep != "" { path = keep }
	var pass bytes.Buffer
	png.Encode( &pass , image.NewGray( image.Rect( 0 , 0 , 100 , 100 ) ) )
	each := ticket.Ticket{ Family: "Family Size ( 2 )" , Total: "Total ( 12 )" , Each: "Per Person :" , Items: []ticket.Item{ { Text: "( 6 ) Clothing Items" } } , Name: "Testina Sample" , Barcode: "abC-9" , Pass: pass.Bytes() }
	on , err := spool( printer , path , 4 , 6 , []ticket.Ticket{ each , each } )
	if err != nil { t.Fatal( err ) }
	content , err := os.ReadFile( path )
	if err != nil || bytes.HasPrefix( content , []byte( "%PDF" ) ) == false { t.Errorf( "%d bytes, %v" , len( content ) , err ) }
	t.Logf( "paper %.2fx%.2f, %d bytes" , on.Width , on.Height , len( content ) )
	if _ , err = spool( "No such printer" , path , 4 , 6 , []ticket.Ticket{ each } ); err == nil { t.Error( "printed on a printer there is not" ) }
}

// A printer set to both sides is told one side, and keeps its other settings.
func TestOneSide( t *testing.T ) {
	preferences := make( []byte , preferencesLeast )
	binary.LittleEndian.PutUint32( preferences[ fieldsAt: ] , 0x2 )
	binary.LittleEndian.PutUint16( preferences[ duplexAt: ] , 2 )
	oneSide( preferences )
	if fields := binary.LittleEndian.Uint32( preferences[ fieldsAt: ] ); fields != 0x1002 { t.Errorf( "fields %x" , fields ) }
	if sides := binary.LittleEndian.Uint16( preferences[ duplexAt: ] ); sides != 1 { t.Errorf( "sides %d" , sides ) }
}
