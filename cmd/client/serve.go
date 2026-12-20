package main

import (
	os "os"
	context "context"
	subtle "crypto/subtle"
	json "encoding/json"
	errors "errors"
	log "log"
	net "net"
	http "net/http"
	strings "strings"
	sync "sync"
	time "time"

	ticket "github.com/8529398670/MastersClosetTracker/cmd/client/ticket"
)

// The page has this address in static/js/closet/printer.js and client.js, and
// the app in its security policy (server/middleware).
const address = "127.0.0.1:5961"

// self is this program's own pages' origin.
const self = "http://" + address

// sendWait is how long printing may take.
const sendWait = 45 * time.Second

const (
	maxBody = 1 << 20
	// A whole offline queue may go up at once.
	maxRelayed = 32 << 20
	// A mistyped number of guests must not empty the roll.
	maxTickets = 60
	secretHeader = "X-Client-Secret"
)

type helper struct {
	folder string
	// closet is the closet's server, as an origin.
	closet string

	mu       sync.Mutex
	settings settings

	stop     func()
	// A newer copy is in place: serve ends with errUpdated.
	updated  bool
	pairs    pairing
	releases *releases
	relay    http.Handler
	// The closet's cookies: this laptop's sign-in.
	jar      *session

	// The closet key and opened records, while it is unlocked.
	held held

	// One ticket at a time.
	printing sync.Mutex
	printers func() ( []printer , error )
	send     func( printer string , speed int , width float64 , height float64 , tickets []ticket.Ticket ) ( on paper , err error )
}

// order is what the page sends to /print. Nothing in it is a path or a
// command: a page must not choose what runs on the laptop.
type order struct {
	Printer string          `json:"printer"`
	Speed   int             `json:"speed"`
	Width   float64         `json:"width"`
	Height  float64         `json:"height"`
	Tickets []ticket.Ticket `json:"tickets"`
}

func serve( folder string , show bool ) ( err error ) {
	found , err := readSettings( folder )
	if err != nil {
		err = errors.New( "it is not installed: open the installer first" )
		return
	}
	ctx , stop := context.WithCancel( context.Background() )
	defer stop()
	// Calls to the closet's server; the live updates' stream is long, so
	// only reaching the server is timed.
	transport := &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           ( &net.Dialer{ Timeout: 10 * time.Second , KeepAlive: 30 * time.Second } ).DialContext,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: 60 * time.Second,
		IdleConnTimeout:       90 * time.Second,
		ForceAttemptHTTP2:     true,
	}
	nudge := make( chan struct{} , 1 )
	helper := &helper{ folder: folder , closet: found.Closet , settings: found , stop: stop , printers: printers , send: send }
	helper.releases = openReleases( folder , found.Closet , &http.Client{ Transport: transport , Timeout: 2 * time.Minute } )
	jar := openSession( folder )
	helper.jar = jar
	if helper.relay , err = newRelay( found.Closet , jar , transport , nudge ); err != nil { return }
	go helper.releases.keepUp( ctx , nudge )
	// What an update left behind on Windows.
	_ = os.Remove( program( folder ) + ".old" )
	go helper.keepCurrent( ctx , &http.Client{ Transport: transport , Timeout: 5 * time.Minute } , jar )
	go helper.held.keepUp( ctx )

	// Browsers send every cookie of 127.0.0.1, whatever port set it.
	server := &http.Server{ Addr: address , Handler: helper , ReadHeaderTimeout: 10 * time.Second , IdleTimeout: 2 * time.Minute , MaxHeaderBytes: 256 << 10 }
	listener , err := net.Listen( "tcp" , address )
	if err != nil { return }
	ended := make( chan error , 1 )
	go func() { ended <- server.Serve( listener ) }()
	log.Printf( "client %s on %s for %s" , version , address , found.Closet )
	if show { go helper.show() }
	select {
	case err = <-ended:
	case <-ctx.Done():
		// A ticket being printed is finished first.
		closing , cancel := context.WithTimeout( context.Background() , sendWait )
		defer cancel()
		err = server.Shutdown( closing )
		if err == nil && helper.updated { err = errUpdated }
	}
	return
}

// show opens the closet in the browser, letting it in.
func ( helper *helper ) show() {
	if err := openBrowser( self + "/pair#" + helper.pairs.make() ); err != nil { log.Printf( "open: %v" , err ) }
}

func ( helper *helper ) secret() ( secret string ) {
	helper.mu.Lock()
	secret = helper.settings.Secret
	helper.mu.Unlock()
	return
}

// bySecret says whether a request carries the secret in settings.json:
// another copy of this program, never a page.
func ( helper *helper ) bySecret( r *http.Request ) ( ok bool ) {
	secret := helper.secret()
	ok = secret != "" && r.Header.Get( "Origin" ) == "" && subtle.ConstantTimeCompare( []byte( r.Header.Get( secretHeader ) ) , []byte( secret ) ) == 1
	return
}

func ( helper *helper ) ServeHTTP( w http.ResponseWriter , r *http.Request ) {
	header := w.Header()
	header.Set( "Vary" , "Origin" )
	// Another name that leads here is a page trying to look like this
	// computer's own (DNS rebinding).
	if r.Host != address {
		refuse( w , http.StatusForbidden , "client_refused" , "" )
		return
	}
	origin := r.Header.Get( "Origin" )

	// Another copy of this program.
	switch r.Method + " " + r.URL.Path {
	case "POST /stop" , "POST /local/pair-code":
		if helper.bySecret( r ) == false {
			refuse( w , http.StatusForbidden , "client_refused" , "" )
			return
		}
		if r.URL.Path == "/stop" {
			answer( w , http.StatusOK , map[string]any{ "stopping": true } )
			helper.stop()
			return
		}
		answer( w , http.StatusOK , map[string]any{ "code": helper.pairs.make() } )
		return
	}

	// The server's own page, printing from there (closet/printer.js).
	if origin != "" && origin == helper.closet && ( r.URL.Path == "/status" || r.URL.Path == "/print" ) {
		header.Set( "Cache-Control" , "no-store" )
		header.Set( "Access-Control-Allow-Origin" , origin )
		helper.printerRoutes( w , r , true )
		return
	}

	if helper.pairRoutes( w , r ) { return }

	// Everything else is for a browser that was let in, on a page of its own.
	if helper.admitted( r ) == false {
		if r.Method == http.MethodGet && strings.HasPrefix( r.URL.Path , "/api/" ) == false {
			page( w , http.StatusForbidden , strangerPage )
			return
		}
		refuse( w , http.StatusForbidden , "client_not_paired" , "" )
		return
	}
	// A browser says where a request comes from. Another site may send a
	// form or open an address here, but not as this origin.
	if site := r.Header.Get( "Sec-Fetch-Site" ); site != "" && site != "same-origin" && site != "none" {
		refuse( w , http.StatusForbidden , "client_refused" , "" )
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead && origin != self {
		refuse( w , http.StatusForbidden , "client_refused" , "" )
		return
	}

	// Not signed in until the PIN is typed (pin.go).
	if helper.pending() != "" {
		helper.pinRoutes( w , r )
		return
	}

	switch {
	case r.URL.Path == "/status" || r.URL.Path == "/print":
		header.Set( "Cache-Control" , "no-store" )
		helper.printerRoutes( w , r , false )
	case r.URL.Path == "/local/release/ready" && r.Method == http.MethodPost:
		// The page asks before it moves onto a new release (closet/offline.js).
		ctx , cancel := context.WithTimeout( r.Context() , 2 * time.Minute )
		defer cancel()
		ready , err := helper.releases.refresh( ctx )
		if err != nil { log.Printf( "release: %v" , err ) }
		answer( w , http.StatusOK , map[string]any{ "ready": ready } )
	case r.URL.Path == "/local/held" || strings.HasPrefix( r.URL.Path , "/local/held/" ):
		header.Set( "Cache-Control" , "no-store" )
		helper.held.routes( w , r )
	case helper.releases.serve( w , r ):
	case strings.HasPrefix( r.URL.Path , "/local/" ):
		refuse( w , http.StatusNotFound , "client_refused" , "" )
	default:
		if r.Method == http.MethodGet && strings.HasPrefix( r.URL.Path , "/api/" ) == false && helper.releases.now() == nil {
			page( w , http.StatusServiceUnavailable , firstPage )
			return
		}
		r.Body = http.MaxBytesReader( w , r.Body , maxRelayed )
		helper.relay.ServeHTTP( w , r )
	}
}

// The page before any release is here: the first start needs the network.
const firstPage = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Masters Closet</title>
<style>body{font-family:system-ui,sans-serif;margin:3rem auto;max-width:32rem;padding:0 1rem;color:#333}h1{color:#913C67;font-size:1.4rem}</style>
</head><body><h1>Masters Closet</h1><p>Getting the closet ready on this laptop. It needs the internet this first time. Reload this page in a moment.</p></body></html>
`

func ( helper *helper ) printerRoutes( w http.ResponseWriter , r *http.Request , cross bool ) {
	header := w.Header()
	switch r.Method + " " + r.URL.Path {
	case "OPTIONS /status" , "OPTIONS /print":
		if cross == false {
			refuse( w , http.StatusNotFound , "client_refused" , "" )
			return
		}
		header.Set( "Access-Control-Allow-Methods" , "GET, POST" )
		header.Set( "Access-Control-Allow-Headers" , "Content-Type" )
		// Some browsers ask this before a page may reach this computer.
		if r.Header.Get( "Access-Control-Request-Private-Network" ) != "" { header.Set( "Access-Control-Allow-Private-Network" , "true" ) }
		w.WriteHeader( http.StatusNoContent )
	case "GET /status":
		list , err := helper.printers()
		if err != nil {
			log.Printf( "printers: %v" , err )
			refuse( w , http.StatusInternalServerError , "printer_failed" , err.Error() )
			return
		}
		reply := map[string]any{ "version": version , "printers": append( []printer{} , list... ) }
		// Which of them the pin Closet Settings keeps names now, or null.
		if pin := r.URL.Query().Get( "pin" ); pin != "" {
			reply[ "pinned" ] = nil
			if found , ok := pinnedIn( list , pin ); ok { reply[ "pinned" ] = found }
		}
		answer( w , http.StatusOK , reply )
	case "POST /print": helper.print( w , r )
	default: refuse( w , http.StatusNotFound , "printer_refused" , "" )
	}
}

func ( helper *helper ) print( w http.ResponseWriter , r *http.Request ) {
	var asked order
	// Only this type makes a browser ask before it sends (CORS).
	err := errors.New( "not json" )
	if strings.HasPrefix( r.Header.Get( "Content-Type" ) , "application/json" ) { err = json.NewDecoder( http.MaxBytesReader( w , r.Body , maxBody ) ).Decode( &asked ) }
	size := func( inches float64 ) ( ok bool ) {
		ok = inches >= 1 && inches <= 20
		return
	}
	if err != nil || size( asked.Width ) == false || size( asked.Height ) == false || asked.Speed < 1 || asked.Speed > 20 || len( asked.Tickets ) == 0 {
		refuse( w , http.StatusBadRequest , "printer_invalid" , "" )
		return
	}
	if len( asked.Tickets ) > maxTickets {
		refuse( w , http.StatusBadRequest , "printer_too_many" , "" )
		return
	}
	helper.printing.Lock()
	defer helper.printing.Unlock()
	// The page sends the pin Closet Settings keeps, which finds the printer
	// under whatever name it has now.
	list , err := helper.printers()
	found , ok := pinnedIn( list , asked.Printer )
	if err == nil && ok == false {
		log.Printf( "no printer for %q" , readPin( asked.Printer ).Name )
		refuse( w , http.StatusConflict , "printer_unknown" , readPin( asked.Printer ).Name )
		return
	}
	var on paper
	if err == nil { on , err = helper.send( found.Name , asked.Speed , asked.Width , asked.Height , asked.Tickets ) }
	if err != nil {
		log.Printf( "print: %v" , err )
		refuse( w , http.StatusInternalServerError , "printer_failed" , err.Error() )
		return
	}
	log.Printf( "printed %d on %q, paper %gx%g" , len( asked.Tickets ) , found.Name , on.Width , on.Height )
	answer( w , http.StatusOK , map[string]any{ "printed": len( asked.Tickets ) } )
}

func answer( w http.ResponseWriter , status int , body map[string]any ) {
	w.Header().Set( "Content-Type" , "application/json" )
	w.Header().Set( "Cache-Control" , "no-store" )
	w.WriteHeader( status )
	_ = json.NewEncoder( w ).Encode( body )
}

// refuse answers with a code language.yaml has words for, and what the system
// said, if anything.
func refuse( w http.ResponseWriter , status int , code string , detail string ) {
	answer( w , status , map[string]any{ "error": code , "detail": detail } )
}
