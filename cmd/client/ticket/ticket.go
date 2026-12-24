// Package ticket draws the 4x6 check-in ticket, as a PDF or as the printer's
// own dots, in memory.
//
// The browser sends the ticket already worded in the family's language
// (static/js/closet/printer.js), so the phrases are kept in one place. The
// layout was tuned against the real label printer by the app this replaces.
// The browser's own print page draws the same one: change both together.
package ticket

import (
	bytes "bytes"
	_ "embed"
	fmt "fmt"
	image "image"
	png "image/png"
	math "math"

	gofpdf "github.com/jung-kurt/gofpdf"
)

//go:embed assets/logo.png
var logoBytes []byte

// The layout's own size in inches. Another page size scales it.
const (
	layoutWidth  = 4.0
	layoutHeight = 6.0
)

// Item is one line of what each person may take.
type Item struct {
	Text string `json:"text"`
	// Inner: part of the line above it, so further in.
	Inner bool `json:"inner"`
}

// Ticket is one page, as it reads.
type Ticket struct {
	// Guest titles a guest's own ticket. Empty on the family's.
	Guest  string `json:"guest"`
	Family string `json:"family"`
	Total  string `json:"total"`
	// Guests counts the guests on the family's ticket. Empty without any.
	Guests  string `json:"guests"`
	Each    string `json:"each"`
	Items   []Item `json:"items"`
	Name    string `json:"name"`
	Barcode string `json:"barcode"`
	// Pass is the QR code, a PNG that the page drew (ClosetPass.picture in
	// static/js/closet/pass.js) without a white edge. It goes beside the barcode,
	// or under the name without one.
	Pass []byte `json:"pass"`
	// RTL: the language reads from right to left.
	RTL bool `json:"rtl"`
}

// PDF draws tickets of width by height inches in the middle of paper, one on
// each page. They are smaller when the paper is.
func PDF( width float64 , height float64 , paperWidth float64 , paperHeight float64 , tickets []Ticket ) ( content []byte , err error ) {
	pdf := gofpdf.NewCustom( &gofpdf.InitType{ UnitStr: "in" , Size: gofpdf.SizeType{ Wd: paperWidth , Ht: paperHeight } } )
	pdf.SetMargins( 0 , 0 , 0 )
	pdf.SetAutoPageBreak( false , 0 )
	text , err := newWriter()
	if err != nil { return }
	scale := math.Min( math.Min( width , paperWidth ) / layoutWidth , math.Min( height , paperHeight ) / layoutHeight )
	for at , each := range tickets {
		pdf.AddPage()
		pdf.TransformBegin()
		pdf.TransformTranslate( ( paperWidth - layoutWidth * scale ) / 2 , ( paperHeight - layoutHeight * scale ) / 2 )
		pdf.TransformScale( scale * 100 , scale * 100 , 0 , 0 )
		err = draw( pdfCanvas{ pdf } , text , each , at )
		pdf.TransformEnd()
		if err != nil { return }
	}
	var out bytes.Buffer
	if err = pdf.Output( &out ); err != nil { return }
	content = out.Bytes()
	return
}

// Dots draws tickets of width by height inches for a printer with this many
// dots to an inch across and down, and gives them to use one at a time: at 600
// dots, one is nine megabytes.
func Dots( width float64 , height float64 , across float64 , down float64 , tickets []Ticket , use func( *image.Gray ) error ) ( err error ) {
	text , err := newWriter()
	if err != nil { return }
	scale := math.Min( width / layoutWidth , height / layoutHeight )
	for at , each := range tickets {
		page := newDotCanvas( int( width * across ) , int( height * down ) )
		page.across , page.down = scale * across , scale * down
		page.left , page.top = ( width - layoutWidth * scale ) / 2 * across , ( height - layoutHeight * scale ) / 2 * down
		if err = draw( page , text , each , at ); err != nil { return }
		if err = use( page.finish() ); err != nil { return }
	}
	return
}

// passMost is above any size the page draws, so that a small file cannot unpack
// to one that fills the memory.
const passMost = 2000

func checkPass( content []byte ) ( err error ) {
	about , err := png.DecodeConfig( bytes.NewReader( content ) )
	if err != nil { return fmt.Errorf( "the QR code is not a PNG: %w" , err ) }
	if about.Width != about.Height || about.Width > passMost { err = fmt.Errorf( "the QR code is %d by %d" , about.Width , about.Height ) }
	return
}

func draw( on canvas , text *writer , ticket Ticket , at int ) ( err error ) {
	text.on = on
	const (
		center    = layoutWidth / 2
		centerMax = layoutWidth - 0.5
		edge      = layoutWidth - 0.25
	)
	centered := func( line string , size float64 , smallest float64 , y float64 ) {
		text.centered( text.shape( line , ticket.RTL ) , size , smallest , centerMax , center , y )
	}
	phrases := ticket.Guest + ticket.Family + ticket.Total + ticket.Guests + ticket.Each
	for _ , item := range ticket.Items { phrases += item.Text }
	// One font for every phrase, whatever letters each of them has.
	text.prefer( phrases )

	if err = on.picture( "logo" , logoBytes , 0.5 , 0.10 , 3 ); err != nil { return }

	// An extra line near the top moves what is under it. The name and the
	// barcode stay where they are.
	top , block := 0.0 , 0.0
	if ticket.Guest != "" {
		top , block = 0.25 , 0.25
		centered( ticket.Guest , 18 , 11 , 1.45 + top )
	}
	centered( ticket.Family , 20 , 12 , 1.8 + top )
	centered( ticket.Total , 16 , 9 , 2.1 + top )
	if ticket.Guests != "" {
		block += 0.3
		centered( ticket.Guests , 16 , 9 , 2.4 + top )
	}

	// What each person may take: all in the largest size that fits every line.
	const first , step = 0.19 , 0.3
	lines := []Item{ { Text: ticket.Each } }
	lines = append( lines , ticket.Items... )
	shaped , indents , size := []line{} , []float64{} , 12.0
	for at , item := range lines {
		indent := first
		if at > 0 { indent += 0.25 }
		if item.Inner { indent += 0.25 }
		each := text.shape( item.Text , ticket.RTL )
		shaped , indents = append( shaped , each ) , append( indents , indent )
		size = math.Min( size , each.fit( 12 , 8 , edge - indent ) )
	}
	for at , each := range shaped {
		x := indents[ at ]
		if ticket.RTL { x = layoutWidth - x - each.width( size ) }
		text.write( each , size , x , 2.5 + block + step * float64( at ) )
	}

	// A name may be in another script than the language.
	text.prefer( ticket.Name )
	name_x , name_y , name_max , code_y := center , 5.4 , centerMax , 5.5
	if len( ticket.Pass ) > 0 {
		// Big enough for a phone's camera.
		size , top := 1.2 , 4.68
		// The name's place is free without one.
		if ticket.Name == "" && ticket.Barcode == "" { size , top = 1.4 , 4.45 }
		left := center - size / 2
		name_y = 4.6
		if ticket.Barcode != "" {
			// Two columns: the code on the left, and the name over the barcode
			// on the right.
			left , top = 0.3 , 4.6
			column := left + size + 0.2
			name_max = edge - column
			name_x , name_y , code_y = column + name_max / 2 , 5.1 , 5.25
		}
		if err = checkPass( ticket.Pass ); err != nil { return }
		if err = on.picture( fmt.Sprintf( "pass-%d" , at ) , ticket.Pass , left , top , size ); err != nil { return }
	}
	text.centered( text.shape( ticket.Name , false ) , 16 , 8 , name_max , name_x , name_y )
	if ticket.Barcode != "" {
		const width , height = 1.5 , 0.4
		var widths string
		if widths , err = barcodeWidths( ticket.Barcode ); err != nil { return }
		on.bars( widths , name_x - width / 2 , code_y , width , height )
	}
	return
}
