package main

import "testing"

func TestChoose( t *testing.T ) {
	for _ , each := range []struct{ loaded , want string }{
		{ "" , "" },
		{ "unknown" , "" },
		{ "na_index-4x6_4x6in" , "" },
		{ "na_letter_8.5x11in,na_index-4x6_4x6in" , "" },
		{ "na_letter_8.5x11in,om_small-photo_100x150mm" , "" },
		{ "custom_label_6x4in" , "" },
		{ "custom_min_1x1in,custom_max_4.25x100in" , "" },
		{ "na_letter_8.5x11in,na_letter_8.5x11in" , "na_letter_8.5x11in" },
		{ "na_legal_8.5x14in,na_5x7_5x7in,iso_a4_210x297mm" , "na_5x7_5x7in" },
		{ "na_index-3x5_3x5in,na_letter_8.5x11in" , "na_letter_8.5x11in" },
		{ "na_letter_8.5x11in,na_index-3x5_3x5in" , "na_letter_8.5x11in" },
		{ "custom_tiny_2x1in,na_index-3x5_3x5in" , "na_index-3x5_3x5in" },
	} {
		if got := choose( papers( each.loaded ) , 4 , 6 ); got.Name != each.want { t.Errorf( "%q: %q, not %q" , each.loaded , got.Name , each.want ) }
	}
}

func TestPapersAreListedOnce( t *testing.T ) {
	if got := papers( "na_letter_8.5x11in,na_letter_8.5x11in,na_index-4x6_4x6in" ); len( got ) != 2 { t.Errorf( "%+v" , got ) }
}
