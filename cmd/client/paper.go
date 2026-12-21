package main

import (
	math "math"
	regexp "regexp"
	slices "slices"
	strconv "strconv"
	strings "strings"
)

// paper is a size in inches. Its name is the one printers use for it (PWG
// 5101.1), or empty for the size the closet asked for.
type paper struct {
	Name   string  `json:"name"`
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}

var paperName = regexp.MustCompile( `_([0-9.]+)x([0-9.]+)(in|mm)$` )

// papers reads a printer's list of what is loaded, like
// "na_letter_8.5x11in,na_index-4x6_4x6in".
func papers( list string ) ( found []paper ) {
	for _ , name := range strings.Split( list , "," ) {
		name = strings.TrimSpace( name )
		// The shortest and longest of a roll, not a sheet.
		if strings.Contains( name , "_min_" ) || strings.Contains( name , "_max_" ) { continue }
		parts := paperName.FindStringSubmatch( name )
		if parts == nil { continue }
		width , _ := strconv.ParseFloat( parts[ 1 ] , 64 )
		height , _ := strconv.ParseFloat( parts[ 2 ] , 64 )
		if parts[ 3 ] == "mm" { width , height = width / 25.4 , height / 25.4 }
		if width < 1 || height < 1 { continue }
		if slices.ContainsFunc( found , func( each paper ) bool { return each.Name == name } ) { continue }
		found = append( found , paper{ Name: name , Width: width , Height: height } )
	}
	return
}

// choose picks what to print a ticket of width by height on: that size when it
// is loaded, or when the printer does not say what is. Otherwise the smallest
// loaded paper the ticket fits on, or else the largest, so that the printer
// does not stop to ask for other paper.
func choose( loaded []paper , width float64 , height float64 ) ( chosen paper ) {
	const near = 0.1
	asked := paper{ Width: width , Height: height }
	same := func( one float64 , other float64 ) bool { return math.Abs( one - other ) <= near }
	holds := func( each paper ) bool { return each.Width >= width - near && each.Height >= height - near }
	for _ , each := range loaded {
		if same( each.Width , width ) && same( each.Height , height ) || same( each.Width , height ) && same( each.Height , width ) { return asked }
		better := each.Width * each.Height > chosen.Width * chosen.Height
		if holds( each ) { better = holds( chosen ) == false || better == false }
		if holds( each ) == false && holds( chosen ) { better = false }
		if better { chosen = each }
	}
	if chosen.Name == "" { chosen = asked }
	return
}
