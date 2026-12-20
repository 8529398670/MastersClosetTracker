package main

import (
	testing "testing"
)

// A pinned printer is found again after it is renamed, and a guess is not made.
func TestAPinFindsItsPrinter( t *testing.T ) {
	zebra := printer{ Name: "ZDesigner ZD421-203dpi" , Model: "ZDesigner ZD421-203dpi ZPL" , ids: []string{ `USBPRINT\ZEBRA_TECHNOLOGIESZTC_ZD421\7&1A2B&0&USB001` } }
	office := printer{ Name: "Office" , Model: "HP LaserJet" , ids: []string{ "usb://HP/LaserJet?serial=A1" } }
	pin := pinOf( zebra )
	renamed := zebra
	renamed.Name = "ZDesigner ZD421-203dpi (Copy 1)"
	sameModel := printer{ Name: "Second Zebra" , Model: zebra.Model , ids: []string{ "other" } }
	cases := []struct {
		about string
		list  []printer
		pin   string
		want  string
	}{
		{ "as it was" , []printer{ office , zebra } , pin , zebra.Name },
		{ "renamed" , []printer{ office , renamed } , pin , renamed.Name },
		{ "renamed, beside another of its model" , []printer{ sameModel , renamed } , pin , renamed.Name },
		{ "replaced by one of its model" , []printer{ office , sameModel } , pin , sameModel.Name },
		{ "gone" , []printer{ office } , pin , "" },
		{ "a bare name" , []printer{ office , zebra } , "Office" , "Office" },
		{ "an unknown name" , []printer{ office } , "Labels" , "" },
	}
	for _ , each := range cases {
		found , ok := pinnedIn( each.list , each.pin )
		if ok != ( each.want != "" ) || found.Name != each.want { t.Errorf( "%s: found %q (%v), want %q" , each.about , found.Name , ok , each.want ) }
	}
	// A printer and its fax queue, on one device: the printer is found again.
	queue := printer{ Name: "Brother" , Model: "Brother MFC" , ids: []string{ "urn:uuid:1" , "dnssd://Brother" } }
	fax := printer{ Name: "Brother Fax" , Model: "Brother MFC" , ids: []string{ "urn:uuid:2" , "dnssd://Brother" } }
	moved := queue
	moved.Name = "Brother (2)"
	if found , _ := pinnedIn( []printer{ fax , moved } , pinOf( queue ) ); found.Name != moved.Name { t.Errorf( "found %q, not the renamed printer" , found.Name ) }
	// Two of its model and neither its marks nor its name: no guess.
	twin := sameModel
	twin.Name = "Third Zebra"
	if found , ok := pinnedIn( []printer{ sameModel , twin } , pin ); ok { t.Errorf( "guessed %q" , found.Name ) }
}
