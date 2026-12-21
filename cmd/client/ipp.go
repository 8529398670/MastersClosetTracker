//go:build !windows

package main

import (
	bytes "bytes"
	context "context"
	tls "crypto/tls"
	binary "encoding/binary"
	errors "errors"
	fmt "fmt"
	io "io"
	net "net"
	http "net/http"
	url "net/url"
	time "time"
)

// The Internet Printing Protocol (RFC 8010, RFC 8011), as far as this program
// needs it: CUPS, which prints on macOS and Linux, speaks it, and so do network
// printers.

const (
	ippPrintJob      = 0x0002
	ippGetPrinter    = 0x000b
	ippCancelMyJobs  = 0x0039
	ippGetDefault    = 0x4001 // only CUPS
	ippGetPrinters   = 0x4002 // only CUPS
	ippNotFound      = 0x0406
	ippVersion       = 0x0200
	ippMaxAnswer     = 4 << 20
	ippOperation     = 0x01
	ippJob           = 0x02
	ippEnd           = 0x03
	ippInteger       = 0x21
	ippBoolean       = 0x22
	ippName          = 0x42
	ippKeyword       = 0x44
	ippURI           = 0x45
	ippCharset       = 0x47
	ippLanguage      = 0x48
	ippMimeType      = 0x49
	ippLastDelimiter = 0x0f
)

// cupsSockets is where CUPS answers on this computer: macOS, then Linux.
var cupsSockets = []string{ "/private/var/run/cupsd" , "/run/cups/cups.sock" , "/var/run/cups/cups.sock" }

// attribute is one setting, or one part of an answer.
type attribute struct {
	tag   byte
	name  string
	value string
}

func ippAttributes( into *bytes.Buffer , attributes []attribute ) {
	for _ , each := range attributes {
		into.WriteByte( each.tag )
		for _ , part := range []string{ each.name , each.value } {
			_ = binary.Write( into , binary.BigEndian , uint16( len( part ) ) )
			into.WriteString( part )
		}
	}
}

// ippRequest is one question, with what to print after it, if anything.
func ippRequest( operation uint16 , about []attribute , job []attribute , document []byte ) ( request []byte ) {
	var out bytes.Buffer
	_ = binary.Write( &out , binary.BigEndian , []uint16{ ippVersion , operation , 0 , 1 } )
	out.WriteByte( ippOperation )
	ippAttributes( &out , []attribute{ { ippCharset , "attributes-charset" , "utf-8" } , { ippLanguage , "attributes-natural-language" , "en" } } )
	ippAttributes( &out , about )
	if len( job ) > 0 {
		out.WriteByte( ippJob )
		ippAttributes( &out , job )
	}
	out.WriteByte( ippEnd )
	out.Write( document )
	request = out.Bytes()
	return
}

var (
	errAnswer   = errors.New( "the printer's answer cannot be read" )
	errNotFound = errors.New( "the printing system does not have this printer" )
)

// ippAnswer reads an answer. Each group in it, such as one printer, is a map of
// names to their values.
func ippAnswer( content []byte ) ( status uint16 , groups []map[string][]string , err error ) {
	if len( content ) < 8 {
		err = errAnswer
		return
	}
	status , content = binary.BigEndian.Uint16( content[ 2: ] ) , content[ 8: ]
	part := func() ( read string , ok bool ) {
		if len( content ) < 2 { return }
		size := int( binary.BigEndian.Uint16( content ) )
		if ok = len( content ) >= 2 + size; ok { read , content = string( content[ 2:2 + size ] ) , content[ 2 + size: ] }
		return
	}
	name := ""
	for len( content ) > 0 {
		tag := content[ 0 ]
		content = content[ 1: ]
		if tag == ippEnd { return }
		if tag <= ippLastDelimiter {
			groups = append( groups , map[string][]string{} )
			continue
		}
		next , named := part()
		value , valued := part()
		if named == false || valued == false || len( groups ) == 0 { break }
		// One more value of the same has no name.
		if next != "" { name = next }
		last := groups[ len( groups ) - 1 ]
		last[ name ] = append( last[ name ] , value )
	}
	err = errAnswer
	return
}

// ippAsk sends a request to a printer and answers its groups.
func ippAsk( client *http.Client , address string , request []byte ) ( groups []map[string][]string , err error ) {
	response , err := client.Post( address , "application/ipp" , bytes.NewReader( request ) )
	if err != nil { return }
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		err = fmt.Errorf( "the printer answered %s" , response.Status )
		return
	}
	content , err := io.ReadAll( io.LimitReader( response.Body , ippMaxAnswer ) )
	if err != nil { return }
	status , groups , err := ippAnswer( content )
	if err != nil || status < 0x0100 { return }
	if status == ippNotFound {
		err = errNotFound
		return
	}
	said := ""
	if len( groups ) > 0 && len( groups[ 0 ][ "status-message" ] ) > 0 { said = groups[ 0 ][ "status-message" ][ 0 ] }
	err = fmt.Errorf( "the printer refused (%04x) %s" , status , said )
	return
}

// cups is the printing system of this computer.
var cups = &http.Client{ Timeout: sendWait , Transport: &http.Transport{ DisableKeepAlives: true , DialContext: func( ctx context.Context , _ string , _ string ) ( connection net.Conn , err error ) {
	dialer := net.Dialer{}
	for _ , path := range cupsSockets {
		if connection , err = dialer.DialContext( ctx , "unix" , path ); err == nil { return }
	}
	err = fmt.Errorf( "the printing system (CUPS) does not answer: %w" , err )
	return
} } }

// nearby asks a printer on the network. Printers sign their own certificates,
// and it is only asked what paper it has. One that was asleep takes seconds.
var nearby = &http.Client{ Timeout: 8 * time.Second , Transport: &http.Transport{ DisableKeepAlives: true , DialContext: ( &net.Dialer{ Timeout: 4 * time.Second } ).DialContext , TLSClientConfig: &tls.Config{ InsecureSkipVerify: true } } }

func queuePath( printer string ) ( path string ) {
	path = "/printers/" + url.PathEscape( printer )
	return
}

func queueURI( printer string ) ( address string ) {
	address = "ipp://localhost" + queuePath( printer )
	return
}
