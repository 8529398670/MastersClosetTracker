//go:build !windows

package main

import (
	net "net"
	url "net/url"
	strconv "strconv"
	strings "strings"
	sync "sync"
	time "time"

	dnsmessage "golang.org/x/net/dns/dnsmessage"
)

// found keeps where a printer answers, by the address the system has for it:
// looking for one takes a moment.
var found sync.Map

// lastLoaded keeps the paper each network printer last said it had, by its
// address, for when it is asleep and does not answer in time.
var lastLoaded sync.Map

// loaded is the paper in a printer. A network printer is asked; when it does
// not answer, it is the paper it last said it had, or else the paper CUPS set
// up for it from what it announced. A printer on a cable, or one too old to
// say, gets nothing, and then the size asked for.
func loaded( printer string ) ( ready []paper ) {
	groups , err := ippAsk( cups , "http://localhost/" , ippRequest( ippGetPrinter , []attribute{
		{ ippURI , "printer-uri" , queueURI( printer ) } , { ippKeyword , "requested-attributes" , "device-uri" } , { ippKeyword , "" , "media-default" },
	} , nil , nil ) )
	if err != nil { return }
	address := strings.Join( values( groups , "device-uri" ) , "" )
	network := strings.HasPrefix( address , "dnssd://" ) || strings.HasPrefix( address , "ipp://" ) || strings.HasPrefix( address , "ipps://" )
	if network == false { return }
	if ready = asked( address ); len( ready ) > 0 {
		lastLoaded.Store( address , ready )
		return
	}
	if known , ok := lastLoaded.Load( address ); ok { return known.([]paper) }
	ready = papers( strings.Join( values( groups , "media-default" ) , "," ) )
	return
}

// asked is what paper a network printer says it has, or nothing when it does
// not answer.
func asked( address string ) ( ready []paper ) {
	place := address
	if known , ok := found.Load( address ); ok {
		place = known.(string)
	} else if strings.HasPrefix( address , "dnssd://" ) { place = find( address ) }
	at , err := url.Parse( place )
	if err != nil || ( at.Scheme != "ipp" && at.Scheme != "ipps" ) { return }
	question := *at
	question.Scheme = map[string]string{ "ipp": "http" , "ipps": "https" }[ at.Scheme ]
	if at.Port() == "" { question.Host = net.JoinHostPort( at.Hostname() , "631" ) }
	groups , err := ippAsk( nearby , question.String() , ippRequest( ippGetPrinter , []attribute{
		{ ippURI , "printer-uri" , place } , { ippKeyword , "requested-attributes" , "media-ready" },
	} , nil , nil ) )
	if err != nil {
		found.Delete( address )
		return
	}
	found.Store( address , place )
	ready = papers( strings.Join( values( groups , "media-ready" ) , "," ) )
	return
}

// paperIn is what loaded says, for the printer list. A network printer that
// has said before is not waited for: that is answered, and it is asked again
// meanwhile.
func paperIn( printer string ) ( ready []paper ) {
	groups , err := ippAsk( cups , "http://localhost/" , ippRequest( ippGetPrinter , []attribute{
		{ ippURI , "printer-uri" , queueURI( printer ) } , { ippKeyword , "requested-attributes" , "device-uri" },
	} , nil , nil ) )
	if err != nil { return }
	if known , ok := lastLoaded.Load( strings.Join( values( groups , "device-uri" ) , "" ) ); ok {
		go loaded( printer )
		return known.([]paper)
	}
	return loaded( printer )
}

// values are what any of the groups has under a name.
func values( groups []map[string][]string , name string ) ( all []string ) {
	for _ , each := range groups { all = append( all , each[ name ]... ) }
	return
}

// find asks the network for a printer the system only knows by name, such as
// dnssd://Labels._ipp._tcp.local./ (RFC 6762, RFC 6763). Empty when nothing
// answers.
func find( address string ) ( place string ) {
	name , _ , _ := strings.Cut( strings.TrimPrefix( address , "dnssd://" ) , "/" )
	name , err := url.PathUnescape( name )
	if err != nil { return }
	scheme := "ipp"
	label , _ , ok := strings.Cut( name , "._ipp._tcp" )
	if ok == false {
		scheme = "ipps"
		if label , _ , ok = strings.Cut( name , "._ipps._tcp" ); ok == false { return }
	}
	name = label + "._" + scheme + "._tcp.local."
	// Go's DNS names cannot hold a dot that is part of the printer's own name.
	asked , err := dnsmessage.NewName( name )
	if err != nil || strings.Contains( label , "." ) { return }
	message := dnsmessage.Message{}
	for _ , kind := range []dnsmessage.Type{ dnsmessage.TypeSRV , dnsmessage.TypeTXT } {
		message.Questions = append( message.Questions , dnsmessage.Question{ Name: asked , Type: kind , Class: dnsmessage.ClassINET } )
	}
	question , err := message.Pack()
	if err != nil { return }
	socket , err := net.ListenUDP( "udp4" , nil )
	if err != nil { return }
	defer socket.Close()
	answer := make( []byte , 9000 )
	// Wi-Fi may lose one, and a printer may be asleep.
	for range 8 {
		if _ , err = socket.WriteToUDP( question , &net.UDPAddr{ IP: net.IPv4( 224 , 0 , 0 , 251 ) , Port: 5353 } ); err != nil { return }
		_ = socket.SetReadDeadline( time.Now().Add( time.Second ) )
		for {
			size , from , err := socket.ReadFromUDP( answer )
			if err != nil { break }
			if host , port , path := findAnswer( answer[ :size ] , name ); port != 0 {
				if host == "" { host = from.IP.String() }
				place = scheme + "://" + net.JoinHostPort( host , strconv.Itoa( port ) ) + "/" + path
				return
			}
		}
	}
	return
}

// findAnswer reads a printer's address, port and path out of an answer. The port
// is 0 when it is about something else, and the address empty when left out.
func findAnswer( content []byte , name string ) ( host string , port int , path string ) {
	path = "ipp/print"
	var answer dnsmessage.Message
	if answer.Unpack( content ) != nil { return }
	machine := ""
	for _ , each := range answer.Answers {
		if strings.EqualFold( each.Header.Name.String() , name ) == false { continue }
		switch record := each.Body.(type) {
		case *dnsmessage.SRVResource: port , machine = int( record.Port ) , record.Target.String()
		case *dnsmessage.TXTResource:
			for _ , part := range record.TXT {
				if rest , ok := strings.CutPrefix( part , "rp=" ); ok { path = strings.TrimPrefix( rest , "/" ) }
			}
		}
	}
	for _ , each := range append( answer.Answers , answer.Additionals... ) {
		record , ok := each.Body.(*dnsmessage.AResource)
		if ok && strings.EqualFold( each.Header.Name.String() , machine ) { host = net.IP( record.A[ : ] ).String() }
	}
	return
}
