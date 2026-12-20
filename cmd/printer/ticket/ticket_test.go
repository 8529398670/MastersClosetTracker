package ticket

import (
	bytes "bytes"
	slices "slices"
	testing "testing"

	gofpdf "github.com/jung-kurt/gofpdf"
)

// Letters in the middle of a word join on both sides (coverage.go).
func TestArabicForms( t *testing.T ) {
	text , err := newWriter( gofpdf.New( "P" , "in" , "A4" , "" ) )
	if err != nil { t.Fatal( err ) }
	for word , want := range map[string]string{ "منتج": "uni066E.medi" , "بيت": "uni066E.medi.wide" } {
		text.prefer( word )
		names := []string{}
		for _ , run := range text.shape( word , true ).runs {
			for _ , glyph := range run.Glyphs { names = append( names , run.Face.GlyphName( glyph.GlyphID ) ) }
		}
		if slices.Contains( names , want ) == false { t.Errorf( "%s: no %s in %v" , word , want , names ) }
	}
}

func TestBarcode( t *testing.T ) {
	// Start B , "a" , "1" , check , stop.
	widths , err := barcodeWidths( "a1" )
	if want := "211214" + "121124" + "123221" + code128[ ( 104 + 65 + 2 * 17 ) % 103 ] + "2331112"; err != nil || widths != want { t.Errorf( "a1: %s, not %s (%v)" , widths , want , err ) }
	if widths , _ = barcodeWidths( "9123456789" ); len( widths ) != 6 * 7 + 7 { t.Errorf( "digits are not in pairs: %s" , widths ) }
	if _ , err = barcodeWidths( "é" ); err == nil { t.Error( "a letter Code 128 does not have was taken" ) }
}

func TestRender( t *testing.T ) {
	each := Ticket{ Family: "Family Size ( 2 )" , Total: "Total ( 12 )" , Each: "Per Person :" , Items: []Item{ { Text: "( 6 ) Clothing Items" } } , Name: "Testina Sample" , Barcode: "abC-9" , Pass: "https://example.org/#abC-9" }
	guest := each
	guest.Guest = "Guest ( 1 )"
	content , err := Render( 4 , 6 , 4 , 6 , []Ticket{ each , guest , {} } )
	if err != nil || bytes.HasPrefix( content , []byte( "%PDF" ) ) == false || bytes.Contains( content , []byte( "/Count 3" ) ) == false { t.Fatalf( "%d bytes, %v" , len( content ) , err ) }
}
