package main

import (
	base64 "encoding/base64"
	json "encoding/json"
	slices "slices"
	strings "strings"
)

// A printer this computer has, with what finds it again after Windows or macOS
// renames it: the name changes, the rest does not.
type printer struct {
	Name    string `json:"name"`
	Model   string `json:"model"`
	Default bool   `json:"default"`
	// Serial is what stays the same when the printer or its queue is renamed:
	// a USB printer's serial number, or a network printer's own uuid. Empty
	// when the system does not say.
	Serial string `json:"serial"`
	// Paper is what is loaded in it, or set in its preferences on Windows.
	// Empty when it does not say.
	Paper []paper `json:"paper"`
	// What Closet Settings keeps for this laptop, and sends back to print.
	Pin string `json:"pin"`
	// Its lasting marks, from the printing system: CUPS's printer-uuid and
	// device-uri (a USB printer's carries its serial number), Windows's device
	// instance id (the same).
	ids []string
}

// pinned is what a pin holds.
type pinned struct {
	Name  string   `json:"n"`
	Model string   `json:"m,omitempty"`
	IDs   []string `json:"i,omitempty"`
}

func pinOf( each printer ) ( pin string ) {
	content , _ := json.Marshal( pinned{ Name: each.Name , Model: each.Model , IDs: each.ids } )
	pin = base64.RawURLEncoding.EncodeToString( content )
	return
}

// readPin answers what a pin holds. Anything else is taken as a printer's name.
func readPin( pin string ) ( held pinned ) {
	content , err := base64.RawURLEncoding.DecodeString( pin )
	if err != nil || json.Unmarshal( content , &held ) != nil || held.Name == "" { held = pinned{ Name: pin } }
	return
}

// withPins gives each printer its pin, in name order.
func withPins( list []printer ) ( out []printer ) {
	out = make( []printer , 0 , len( list ) )
	for _ , each := range list {
		each.Pin = pinOf( each )
		out = append( out , each )
	}
	slices.SortFunc( out , func( a printer , b printer ) int { return strings.Compare( a.Name , b.Name ) } )
	return
}

// pinnedIn answers the printer a pin names, whatever it is called now:
//  1. the one with the most of its lasting marks,
//  2. the only one of its model, or of those the one with its name,
//  3. the one with its name.
// Nothing is found when none fits, or two fit as well, rather than guess.
func pinnedIn( list []printer , pin string ) ( found printer , ok bool ) {
	held := readPin( pin )
	among := func( fits func( printer ) bool ) ( matched []printer ) {
		for _ , each := range list {
			if fits( each ) { matched = append( matched , each ) }
		}
		return
	}
	named := func( matched []printer ) ( one printer , ok bool ) {
		if len( matched ) == 1 { return matched[ 0 ] , true }
		for _ , each := range matched {
			if each.Name == held.Name { return each , true }
		}
		return
	}
	// A printer and its fax queue share the device's address, not their uuid.
	shared := func( each printer ) ( count int ) {
		for _ , id := range each.ids {
			if slices.Contains( held.IDs , id ) { count++ }
		}
		return
	}
	most := 0
	for _ , each := range list { most = max( most , shared( each ) ) }
	if most > 0 {
		if found , ok = named( among( func( each printer ) bool { return shared( each ) == most } ) ); ok { return }
	}
	if held.Model != "" {
		if found , ok = named( among( func( each printer ) bool { return each.Model == held.Model } ) ); ok { return }
	}
	for _ , each := range list {
		if each.Name == held.Name { return each , true }
	}
	return
}
