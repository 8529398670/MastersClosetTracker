package ticket

import (
	errors "errors"
	strings "strings"

	gofpdf "github.com/jung-kurt/gofpdf"
)

// Code 128, as static/js/closet/print_page.js draws it. Each entry is one
// symbol: the widths of its bars and the gaps between them, in turn.
var code128 = strings.Fields( `
	212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221
	223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321
	112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131
	311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114
	122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141
	214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232
` )

const (
	code128B    = 104
	code128C    = 105
	code128Stop = "2331112"
)

var errBarcode = errors.New( "ticket: the barcode has a letter that cannot be drawn" )

// barcodeWidths are the widths of bars and gaps in turn, starting with a bar.
func barcodeWidths( number string ) ( widths string , err error ) {
	start , values := code128B , []int{}
	if len( number ) % 2 == 0 && strings.Trim( number , "0123456789" ) == "" {
		// Two digits to a symbol, so each bar is wider.
		start = code128C
		for at := 0; at < len( number ); at += 2 { values = append( values , int( number[ at ] - '0' ) * 10 + int( number[ at + 1 ] - '0' ) ) }
	} else {
		for at := 0; at < len( number ); at++ {
			if number[ at ] < ' ' || number[ at ] > '~' {
				err = errBarcode
				return
			}
			values = append( values , int( number[ at ] - ' ' ) )
		}
	}
	check := start
	widths = code128[ start ]
	for at , value := range values {
		check += value * ( at + 1 )
		widths += code128[ value ]
	}
	widths += code128[ check % 103 ] + code128Stop
	return
}

func drawBarcode( pdf *gofpdf.Fpdf , number string , x float64 , y float64 , width float64 , height float64 ) ( err error ) {
	widths , err := barcodeWidths( number )
	if err != nil { return }
	modules := 0
	for _ , each := range widths { modules += int( each - '0' ) }
	module := width / float64( modules )
	for at , each := range widths {
		wide := float64( each - '0' ) * module
		if at % 2 == 0 { pdf.Rect( x , y , wide , height , "F" ) }
		x += wide
	}
	return
}
