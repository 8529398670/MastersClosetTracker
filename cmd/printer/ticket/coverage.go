package ticket

import (
	reflect "reflect"

	font "github.com/go-text/typesetting/font"
	tables "github.com/go-text/typesetting/font/opentype/tables"
)

// go-text/typesetting (v0.3.5) skips some of a font's rules: once part of its
// filter for a table of glyph ranges is full, addRange in
// harfbuzz/set_digest.go adds no more of them. Arabic letters then take the
// wrong form in the middle of a word. A table that lists its glyphs one by one
// is not affected, so every one of ranges is turned into that. The check is
// TestArabicForms; without this file it fails.
func listCoverages( face *font.Face ) {
	for _ , lookups := range []any{ &face.GSUB , &face.GPOS } { listIn( reflect.ValueOf( lookups ).Elem() ) }
}

func listIn( value reflect.Value ) {
	switch value.Kind() {
	case reflect.Struct:
		for at := range value.NumField() {
			if value.Type().Field( at ).IsExported() { listIn( value.Field( at ) ) }
		}
	case reflect.Slice , reflect.Array:
		for at := range value.Len() { listIn( value.Index( at ) ) }
	case reflect.Pointer:
		if value.IsNil() == false { listIn( value.Elem() ) }
	case reflect.Interface:
		if value.IsNil() || value.CanSet() == false { return }
		if ranges , ok := value.Interface().( tables.Coverage2 ); ok {
			value.Set( reflect.ValueOf( listed( ranges ) ) )
			return
		}
		// What an interface holds cannot be changed in place.
		inside := reflect.New( value.Elem().Type() ).Elem()
		inside.Set( value.Elem() )
		listIn( inside )
		value.Set( inside )
	}
}

func listed( ranges tables.Coverage2 ) ( list tables.Coverage1 ) {
	for _ , each := range ranges.Ranges {
		for glyph := int( each.StartGlyphID ); glyph <= int( each.EndGlyphID ); glyph++ { list.Glyphs = append( list.Glyphs , tables.GlyphID( glyph ) ) }
	}
	return
}
