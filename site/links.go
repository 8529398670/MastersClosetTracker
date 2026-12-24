package main

import (
	context "context"
	json "encoding/json"
	io "io"
	log "log"
	net "net"
	http "net/http"
	netip "net/netip"
	url "net/url"
	regexp "regexp"
	strings "strings"
	sync "sync"
	time "time"
)

// The link on a ticket: a phone asks here for the family's card, and sends what
// they changed. Both are sealed with a key that is only in the link, after the
// "#", so this server and the closet app pass them on without reading them. The
// closet app is asked over a unix socket that answers these two calls, and
// one for how the QR codes look, and nothing else (server/website).

// linkMost is above what the closet app takes, which has the say.
const linkMost = 12 << 10

// One visitor's calls to /link in linkWindow. A phone makes one or two for each
// page; many phones can share one address.
const linkCalls = 600
const linkWindow = 10 * time.Minute

var linkID = regexp.MustCompile( `^[0-9a-f]{32}$` )

type links struct {
	client *http.Client
	mutex  sync.Mutex
	since  time.Time
	calls  map[string]int
}

// newLinks is nil without a socket, and then no link opens.
func newLinks( socket string ) ( made *links ) {
	if socket == "" { return }
	dialer := net.Dialer{ Timeout: 3 * time.Second }
	made = &links{ calls: map[string]int{} , client: &http.Client{ Timeout: 8 * time.Second , Transport: &http.Transport{
		DialContext: func( ctx context.Context , _ string , _ string ) ( net.Conn , error ) { return dialer.DialContext( ctx , "unix" , socket ) },
		MaxIdleConns: 4 , IdleConnTimeout: 30 * time.Second,
	} } }
	return
}

// visitor is who asks: Cloudflare says, in front of the live website. A home or
// a phone has a whole /64 of IPv6 addresses.
func visitor( r *http.Request ) ( name string ) {
	name = r.Header.Get( "CF-Connecting-IP" )
	if name == "" { name , _ , _ = net.SplitHostPort( r.RemoteAddr ) }
	address , err := netip.ParseAddr( name )
	if err != nil { return "" }
	address = address.Unmap()
	if address.Is6() {
		block , _ := address.Prefix( 64 )
		return block.String()
	}
	return address.String()
}

func ( made *links ) allowed( name string , now time.Time ) ( ok bool ) {
	made.mutex.Lock()
	defer made.mutex.Unlock()
	if now.Sub( made.since ) > linkWindow || len( made.calls ) > 20000 {
		made.since = now
		made.calls = map[string]int{}
	}
	made.calls[ name ]++
	ok = made.calls[ name ] <= linkCalls
	return
}

// refusal answers with why, never kept by the phone.
func refusal( w http.ResponseWriter ) ( refuse func( int , string ) ) {
	w.Header().Set( "Cache-Control" , "no-store" )
	return func( status int , why string ) {
		w.Header().Set( "Content-Type" , "application/json" )
		w.WriteHeader( status )
		json.NewEncoder( w ).Encode( map[string]string{ "error": why } )
	}
}

// look is how the admins want the QR codes to look (static/js/closet/look.js).
func ( made *links ) look( w http.ResponseWriter , r *http.Request ) {
	refuse := refusal( w )
	if r.Method != http.MethodGet {
		w.Header().Set( "Allow" , "GET" )
		refuse( http.StatusMethodNotAllowed , "method not allowed" )
		return
	}
	made.pass( w , r , "/look" , nil , refuse )
}

func ( made *links ) ServeHTTP( w http.ResponseWriter , r *http.Request ) {
	refuse := refusal( w )
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		w.Header().Set( "Allow" , "GET, POST" )
		refuse( http.StatusMethodNotAllowed , "method not allowed" )
		return
	}
	if r.Method == http.MethodPost && ownPage( r ) == false {
		refuse( http.StatusForbidden , "forbidden" )
		return
	}
	id := strings.TrimPrefix( r.URL.Path , "/link/" )
	if linkID.MatchString( id ) == false {
		refuse( http.StatusBadRequest , "bad link" )
		return
	}
	var body io.Reader
	if r.Method == http.MethodPost { body = http.MaxBytesReader( w , r.Body , linkMost ) }
	made.pass( w , r , "/links/" + id , body , refuse )
}

// pass asks the closet app for path, and hands on its answer.
func ( made *links ) pass( w http.ResponseWriter , r *http.Request , path string , body io.Reader , refuse func( int , string ) ) {
	if made == nil {
		refuse( http.StatusServiceUnavailable , "unavailable" )
		return
	}
	if made.allowed( visitor( r ) , time.Now() ) == false {
		w.Header().Set( "Retry-After" , "600" )
		refuse( http.StatusTooManyRequests , "slow down" )
		return
	}
	asked , err := http.NewRequestWithContext( r.Context() , r.Method , "http://closet" + path , body )
	if err != nil {
		refuse( http.StatusBadRequest , "bad request" )
		return
	}
	answer , err := made.client.Do( asked )
	if err != nil {
		// Not the id, which is in the error's address.
		if failed , ok := err.( *url.Error ); ok { err = failed.Err }
		log.Printf( "[links] the closet app does not answer: %v" , err )
		refuse( http.StatusBadGateway , "unavailable" )
		return
	}
	defer answer.Body.Close()
	w.Header().Set( "Content-Type" , "application/json" )
	w.WriteHeader( answer.StatusCode )
	io.Copy( w , io.LimitReader( answer.Body , 128 << 10 ) )
}
