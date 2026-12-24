package ticket

import (
	bytes "bytes"
	image "image"
	png "image/png"
	slices "slices"
	testing "testing"
)

// Letters in the middle of a word join on both sides (coverage.go).
func TestArabicForms( t *testing.T ) {
	text , err := newWriter()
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

func TestPDF( t *testing.T ) {
	each := Ticket{ Family: "Family Size ( 2 )" , Total: "Total ( 12 )" , Each: "Per Person :" , Items: []Item{ { Text: "( 6 ) Clothing Items" } } , Name: "Testina Sample" , Barcode: "abC-9" , Pass: pass( 100 , 100 ) }
	guest := each
	guest.Guest = "Guest ( 1 )"
	content , err := PDF( 4 , 6 , 4 , 6 , []Ticket{ each , guest , {} } )
	if err != nil || bytes.HasPrefix( content , []byte( "%PDF" ) ) == false || bytes.Contains( content , []byte( "/Count 3" ) ) == false { t.Fatalf( "%d bytes, %v" , len( content ) , err ) }
}

// Every module of a barcode is as wide as the next, and nothing is grey.
func TestDots( t *testing.T ) {
	each := Ticket{ Family: "Family Size ( 2 )" , Name: "Testina Sample" , Barcode: "abC-9" , Pass: pass( 100 , 100 ) }
	widths , _ := barcodeWidths( each.Barcode )
	for _ , dots := range []float64{ 203 , 300 , 600 } {
		pages := 0
		err := Dots( 4 , 6 , dots , dots , []Ticket{ each , each } , func( page *image.Gray ) ( err error ) {
			pages++
			if size := page.Bounds().Size(); size != image.Pt( int( 4 * dots ) , int( 6 * dots ) ) { t.Errorf( "%g: %v" , dots , size ) }
			for _ , dot := range page.Pix {
				if dot != 0 && dot != 0xff { t.Fatalf( "%g: a grey dot" , dots ) }
			}
			runs , last := []int{} , uint8( 0xff )
			for x := int( 1.6 * dots ); x < int( 3.9 * dots ); x++ {
				if dot := page.GrayAt( x , int( 5.4 * dots ) ).Y; dot != last { runs , last = append( runs , 0 ) , dot }
				if len( runs ) > 0 { runs[ len( runs ) - 1 ]++ }
			}
			if len( runs ) != len( widths ) + 1 { t.Fatalf( "%g: %d bars and gaps, not %d" , dots , len( runs ) - 1 , len( widths ) ) }
			module := runs[ 0 ] / int( widths[ 0 ] - '0' )
			for at := range widths {
				if runs[ at ] != int( widths[ at ] - '0' ) * module { t.Errorf( "%g: bar %d is %d dots, modules are %d" , dots , at , runs[ at ] , module ) }
			}
			return
		} )
		if err != nil || pages != 2 { t.Errorf( "%g: %d pages, %v" , dots , pages , err ) }
	}
}

// pass is a QR code's stand-in: wide by high dots, black.
func pass( wide int , high int ) ( content []byte ) {
	var out bytes.Buffer
	png.Encode( &out , image.NewGray( image.Rect( 0 , 0 , wide , high ) ) )
	content = out.Bytes()
	return
}

func TestPass( t *testing.T ) {
	for name , content := range map[string][]byte{ "text": []byte( "https://example.org/#abC-9" ) , "not square": pass( 100 , 50 ) , "too large": pass( passMost + 1 , passMost + 1 ) } {
		if _ , err := PDF( 4 , 6 , 4 , 6 , []Ticket{ { Pass: content } } ); err == nil { t.Errorf( "%s was taken" , name ) }
	}
	// It is where the page's own print window has it (print_page.js).
	Dots( 4 , 6 , 203 , 203 , []Ticket{ { Barcode: "abC-9" , Pass: pass( 100 , 100 ) } } , func( page *image.Gray ) ( err error ) {
		for _ , place := range [][3]float64{ { 0.35 , 4.65 , 0 } , { 1.45 , 5.75 , 0 } , { 0.25 , 5 , 0xff } , { 1.55 , 5 , 0xff } , { 1 , 5.85 , 0xff } } {
			if dot := page.GrayAt( int( place[ 0 ] * 203 ) , int( place[ 1 ] * 203 ) ).Y; dot != uint8( place[ 2 ] ) { t.Errorf( "%v: %d" , place , dot ) }
		}
		return
	} )
}
