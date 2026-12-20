package main

import image "image"

// turn puts a page on its side.
func turn( page *image.Gray ) ( turned *image.Gray ) {
	size := page.Bounds().Size()
	turned = image.NewGray( image.Rect( 0 , 0 , size.Y , size.X ) )
	for y := range size.Y {
		for x := range size.X { turned.Pix[ x * turned.Stride + size.Y - 1 - y ] = page.Pix[ y * page.Stride + x ] }
	}
	return
}

// bits is a page as Windows takes it (a DIB): a bit for each dot, 1 for white,
// in lines of whole fours of bytes, the lowest line first.
func bits( page *image.Gray ) ( packed []byte ) {
	size := page.Bounds().Size()
	line := ( size.X + 31 ) / 32 * 4
	packed = make( []byte , line * size.Y )
	for y := range size.Y {
		row := packed[ ( size.Y - 1 - y ) * line: ]
		for x := range size.X {
			if page.Pix[ y * page.Stride + x ] != 0 { row[ x / 8 ] |= 0x80 >> ( x % 8 ) }
		}
	}
	return
}
