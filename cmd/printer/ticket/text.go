package ticket

import (
	bytes "bytes"
	_ "embed"
	math "math"
	slices "slices"

	di "github.com/go-text/typesetting/di"
	font "github.com/go-text/typesetting/font"
	opentype "github.com/go-text/typesetting/font/opentype"
	language "github.com/go-text/typesetting/language"
	shaping "github.com/go-text/typesetting/shaping"
	gofpdf "github.com/jung-kurt/gofpdf"
	fixed "golang.org/x/image/math/fixed"
)

// The PDF library writes one glyph for each letter, from left to right. That
// is wrong for Arabic, Persian, Urdu and Hindi, whose letters join and
// reorder. So text is shaped here, and drawn as outlines.

//go:embed assets/ComicNeue-Regular.ttf
var comicNeue []byte // Latin

//go:embed assets/NotoSans-Regular.ttf
var notoSans []byte // more Latin, Cyrillic, Greek

//go:embed assets/NotoSansArabic-Regular.ttf
var notoSansArabic []byte

//go:embed assets/NotoSansDevanagari-Regular.ttf
var notoSansDevanagari []byte

// Text is shaped once at this size, and scaled.
const shapeSize = 1000

const pointsPerInch = 72

type writer struct {
	pdf       *gofpdf.Fpdf
	faces     []*font.Face
	preferred *font.Face
	segmenter shaping.Segmenter
	shaper    shaping.HarfbuzzShaper
	wrapper   shaping.LineWrapper
}

// line is shaped text: its runs from left to right.
type line struct {
	runs    []shaping.Output
	advance float64
}

func newWriter( pdf *gofpdf.Fpdf ) ( made *writer , err error ) {
	made = &writer{ pdf: pdf }
	for _ , content := range [][]byte{ comicNeue , notoSans , notoSansArabic , notoSansDevanagari } {
		var face *font.Face
		if face , err = font.ParseTTF( bytes.NewReader( content ) ); err != nil { return }
		listCoverages( face )
		made.faces = append( made.faces , face )
	}
	made.preferred = made.faces[ 0 ]
	return
}

// prefer picks the font that has the most of text's letters. The others are
// for what it lacks.
func ( text *writer ) prefer( sample string ) {
	most := -1
	for _ , face := range text.faces {
		count := 0
		for _ , letter := range sample {
			if _ , found := face.NominalGlyph( letter ); found { count += 1 }
		}
		if count > most { most , text.preferred = count , face }
	}
}

// ResolveFace is how the segmenter asks for a letter's font.
func ( text *writer ) ResolveFace( letter rune ) ( found *font.Face ) {
	found = text.preferred
	for _ , face := range append( []*font.Face{ text.preferred } , text.faces... ) {
		if _ , has := face.NominalGlyph( letter ); has {
			found = face
			return
		}
	}
	return
}

func ( text *writer ) shape( words string , rtl bool ) ( shaped line ) {
	letters := []rune( words )
	if len( letters ) == 0 { return }
	direction := di.DirectionLTR
	if rtl { direction = di.DirectionRTL }
	whole := shaping.Input{ Text: letters , RunEnd: len( letters ) , Direction: direction , Size: fixed.I( shapeSize ) , Language: language.NewLanguage( "en" ) }
	runs := []shaping.Output{}
	for _ , part := range text.segmenter.Split( whole , text ) { runs = append( runs , text.shaper.Shape( part ) ) }
	// Never wrapped: this only works out the order of the runs on the line.
	lines , _ := text.wrapper.WrapParagraph( shaping.WrapConfig{ Direction: direction , DisableTrailingWhitespaceTrim: true } , math.MaxInt32 / 64 , letters , shaping.NewSliceIterator( runs ) )
	for _ , each := range lines { shaped.runs = append( shaped.runs , each... ) }
	slices.SortStableFunc( shaped.runs , func( a shaping.Output , b shaping.Output ) ( order int ) {
		order = int( a.VisualIndex - b.VisualIndex )
		return
	} )
	for _ , run := range shaped.runs { shaped.advance += float64( run.Advance ) / 64 }
	return
}

// width in inches at a size in points.
func ( shaped line ) width( size float64 ) ( inches float64 ) {
	inches = shaped.advance / shapeSize * size / pointsPerInch
	return
}

// fit is the largest size from size down to smallest, in half points, at which
// the line is at most width wide. Past smallest it shrinks as far as it must.
func ( shaped line ) fit( size float64 , smallest float64 , width float64 ) ( found float64 ) {
	for found = size; found > smallest; found -= 0.5 {
		if shaped.width( found ) <= width { return }
	}
	found = smallest
	if wide := shaped.width( found ); wide > width { found *= width / wide }
	return
}

func ( text *writer ) centered( shaped line , size float64 , smallest float64 , width float64 , x float64 , y float64 ) {
	size = shaped.fit( size , smallest , width )
	text.write( shaped , size , x - shaped.width( size ) / 2 , y )
}

// write draws a line with its left end at x and its baseline at y.
func ( text *writer ) write( shaped line , size float64 , x float64 , y float64 ) {
	unit := size / pointsPerInch / shapeSize
	for _ , run := range shaped.runs {
		scale := size / pointsPerInch / float64( run.Face.Upem() )
		for _ , glyph := range run.Glyphs {
			if outline , ok := run.Face.GlyphData( glyph.GlyphID ).( font.GlyphOutline ); ok {
				text.outline( outline , scale , x + float64( glyph.XOffset ) / 64 * unit , y - float64( glyph.YOffset ) / 64 * unit )
			}
			x += float64( glyph.Advance ) / 64 * unit
		}
	}
}

func ( text *writer ) outline( outline font.GlyphOutline , scale float64 , x float64 , y float64 ) {
	if len( outline.Segments ) == 0 { return }
	at := func( point opentype.SegmentPoint ) ( across float64 , down float64 ) {
		across , down = x + float64( point.X ) * scale , y - float64( point.Y ) * scale
		return
	}
	for index , segment := range outline.Segments {
		ax , ay := at( segment.Args[ 0 ] )
		bx , by := at( segment.Args[ 1 ] )
		cx , cy := at( segment.Args[ 2 ] )
		switch segment.Op {
		case opentype.SegmentOpMoveTo:
			if index > 0 { text.pdf.ClosePath() }
			text.pdf.MoveTo( ax , ay )
		case opentype.SegmentOpLineTo: text.pdf.LineTo( ax , ay )
		case opentype.SegmentOpQuadTo: text.pdf.CurveTo( ax , ay , bx , by )
		case opentype.SegmentOpCubeTo: text.pdf.CurveBezierCubicTo( ax , ay , bx , by , cx , cy )
		}
	}
	text.pdf.ClosePath()
	text.pdf.DrawPath( "F" )
}
