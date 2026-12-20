package ticket

import (
	bytes "bytes"
	image "image"
	png "image/png"
	math "math"

	gofpdf "github.com/jung-kurt/gofpdf"
	scale "golang.org/x/image/draw"
	vector "golang.org/x/image/vector"
)

// canvas is what a ticket is drawn on, in inches of the layout: a page of a PDF
// for CUPS, or the printer's own dots for Windows.
type canvas interface {
	MoveTo( x float64 , y float64 )
	LineTo( x float64 , y float64 )
	CurveTo( ax float64 , ay float64 , x float64 , y float64 )
	CurveBezierCubicTo( ax float64 , ay float64 , bx float64 , by float64 , x float64 , y float64 )
	ClosePath()
	// fill ends an outline.
	fill()
	// bars draws a barcode: the widths of bars and gaps in turn, starting with
	// a bar.
	bars( widths string , x float64 , y float64 , width float64 , height float64 )
	picture( name string , content []byte , x float64 , y float64 , width float64 ) error
}

func modules( widths string ) ( count int ) {
	for _ , each := range widths { count += int( each - '0' ) }
	return
}

type pdfCanvas struct { *gofpdf.Fpdf }

func ( page pdfCanvas ) fill() { page.DrawPath( "F" ) }

func ( page pdfCanvas ) bars( widths string , x float64 , y float64 , width float64 , height float64 ) {
	module := width / float64( modules( widths ) )
	for at , each := range widths {
		wide := float64( each - '0' ) * module
		if at % 2 == 0 { page.Rect( x , y , wide , height , "F" ) }
		x += wide
	}
}

func ( page pdfCanvas ) picture( name string , content []byte , x float64 , y float64 , width float64 ) ( err error ) {
	options := gofpdf.ImageOptions{ ImageType: "PNG" , ReadDpi: true }
	page.RegisterImageOptionsReader( name , options , bytes.NewReader( content ) )
	page.ImageOptions( name , x , y , width , 0 , false , options , 0 , "" )
	err = page.Error()
	return
}

// dotCanvas draws in black and white only. A label printer has nothing else,
// and its driver would make specks of the grey at an edge.
type dotCanvas struct {
	page *image.Gray
	// outlines are all filled at once, by finish.
	outlines *vector.Rasterizer
	// Dots to an inch of the layout, and where the layout starts.
	across , down float64
	left , top    float64
}

func newDotCanvas( wide int , high int ) ( made *dotCanvas ) {
	made = &dotCanvas{ page: image.NewGray( image.Rect( 0 , 0 , wide , high ) ) , outlines: vector.NewRasterizer( wide , high ) }
	scale.Draw( made.page , made.page.Bounds() , image.White , image.Point{} , scale.Src )
	return
}

func ( page *dotCanvas ) at( x float64 , y float64 ) ( across float32 , down float32 ) {
	across , down = float32( page.left + x * page.across ) , float32( page.top + y * page.down )
	return
}

// area is the whole dots a box covers.
func ( page *dotCanvas ) area( x float64 , y float64 , width float64 , height float64 ) ( area image.Rectangle ) {
	dot := func( place float64 ) ( whole int ) {
		whole = int( math.Round( place ) )
		return
	}
	area = image.Rect( dot( page.left + x * page.across ) , dot( page.top + y * page.down ) , dot( page.left + ( x + width ) * page.across ) , dot( page.top + ( y + height ) * page.down ) )
	return
}

func ( page *dotCanvas ) MoveTo( x float64 , y float64 ) { page.outlines.MoveTo( page.at( x , y ) ) }

func ( page *dotCanvas ) LineTo( x float64 , y float64 ) { page.outlines.LineTo( page.at( x , y ) ) }

func ( page *dotCanvas ) CurveTo( ax float64 , ay float64 , x float64 , y float64 ) {
	a_across , a_down := page.at( ax , ay )
	across , down := page.at( x , y )
	page.outlines.QuadTo( a_across , a_down , across , down )
}

func ( page *dotCanvas ) CurveBezierCubicTo( ax float64 , ay float64 , bx float64 , by float64 , x float64 , y float64 ) {
	a_across , a_down := page.at( ax , ay )
	b_across , b_down := page.at( bx , by )
	across , down := page.at( x , y )
	page.outlines.CubeTo( a_across , a_down , b_across , b_down , across , down )
}

func ( page *dotCanvas ) ClosePath() { page.outlines.ClosePath() }

func ( page *dotCanvas ) fill() {}

// bars gives every module the same whole number of dots, which scans better
// than the exact width: the barcode is a little narrower, in the same middle.
func ( page *dotCanvas ) bars( widths string , x float64 , y float64 , width float64 , height float64 ) {
	count := modules( widths )
	box := page.area( x , y , width , height )
	module := max( 1 , box.Dx() / count )
	left := box.Min.X + ( box.Dx() - module * count ) / 2
	for at , each := range widths {
		wide := int( each - '0' ) * module
		if at % 2 == 0 { scale.Draw( page.page , image.Rect( left , box.Min.Y , left + wide , box.Max.Y ) , image.Black , image.Point{} , scale.Src ) }
		left += wide
	}
}

func ( page *dotCanvas ) picture( _ string , content []byte , x float64 , y float64 , width float64 ) ( err error ) {
	source , err := png.Decode( bytes.NewReader( content ) )
	if err != nil { return }
	size := source.Bounds()
	area := page.area( x , y , width , width * float64( size.Dy() ) / float64( size.Dx() ) )
	scale.CatmullRom.Scale( page.page , area , source , size , scale.Over , nil )
	return
}

// lightest is the palest grey that becomes black. It is past the middle, or the
// logo's thin letters would have gaps at 203 dots to an inch.
const lightest = 184

// finish fills the outlines, and makes every dot black or white.
func ( page *dotCanvas ) finish() ( done *image.Gray ) {
	page.outlines.Draw( page.page , page.page.Bounds() , image.Black , image.Point{} )
	for at , each := range page.page.Pix {
		page.page.Pix[ at ] = 0
		if each > lightest { page.page.Pix[ at ] = 0xff }
	}
	done = page.page
	return
}
