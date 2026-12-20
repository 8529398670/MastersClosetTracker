package main

import (
	image "image"
	reflect "reflect"
	testing "testing"
)

func TestBits( t *testing.T ) {
	page := image.NewGray( image.Rect( 0 , 0 , 9 , 2 ) )
	page.Pix[ 0 ] , page.Pix[ 8 ] , page.Pix[ 9 + 1 ] = 0xff , 0xff , 0xff
	if packed := bits( page ); reflect.DeepEqual( packed , []byte{ 0x40 , 0 , 0 , 0 , 0x80 , 0x80 , 0 , 0 } ) == false { t.Errorf( "%x" , packed ) }
	turned := turn( page )
	if turned.Bounds().Dx() != 2 || turned.GrayAt( 1 , 0 ).Y == 0 || turned.GrayAt( 1 , 8 ).Y == 0 || turned.GrayAt( 0 , 1 ).Y == 0 { t.Errorf( "%v" , turned ) }
}
