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
	slices "slices"
	strings "strings"
	sync "sync"
	time "time"

	ticket "github.com/8529398670/MastersClosetTracker/cmd/client/ticket"
)

// The page has this address in static/js/closet/printer.js, and the app in
// its security policy (server/middleware).
const address = "127.0.0.1:5961"

// self is where another copy of this program reaches it.
const self = "http://" + address

// sendWait is how long printing may take.
const sendWait = 45 * time.Second

const (
	maxBody = 1 << 20
	// A mistyped number of guests must not empty the roll.
	maxTickets = 60
	secretHeader = "X-Client-Secret"
)

type helper struct {
	folder string
	// closet is the closet's server, as an origin: the only page it prints
	// for.
	closet string

	mu       sync.Mutex
	settings settings

	stop     func()
	// A newer copy is in place: serve ends with errUpdated.
	updated  bool

	// One ticket at a time.
	printing sync.Mutex
	printers func() ( []printer , error )
	send     func( printer string , speed int , width float64 , height float64 , tickets []ticket.Ticket ) ( on paper , err error )
	// paper says what is loaded in a printer, for the list. Nil skips it.
	paper func( printer string ) []paper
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
		err = errors.New( "it is not installed: run the command from the closet's Account screen" )
		return
	}
	ctx , stop := context.WithCancel( context.Background() )
	defer stop()
	transport := &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           ( &net.Dialer{ Timeout: 10 * time.Second , KeepAlive: 30 * time.Second } ).DialContext,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: 60 * time.Second,
		IdleConnTimeout:       90 * time.Second,
		ForceAttemptHTTP2:     true,
	}
	helper := &helper{ folder: folder , closet: found.Closet , settings: found , stop: stop , printers: printers , send: send , paper: paperIn }
	// What an update left behind on Windows.
	_ = os.Remove( program( folder ) + ".old" )
	go helper.keepCurrent( ctx , &http.Client{ Transport: transport , Timeout: 5 * time.Minute } )
	// The printers are asked what paper they have now, so that the first
	// ticket does not wait for one to wake.
	go func() {
		if list , failed := printers(); failed == nil { helper.withPaper( list ) }
	}()

	server := &http.Server{ Addr: address , Handler: helper , ReadHeaderTimeout: 10 * time.Second , IdleTimeout: 2 * time.Minute , MaxHeaderBytes: 64 << 10 }
	listener , err := net.Listen( "tcp" , address )
	if err != nil { return }
	ended := make( chan error , 1 )
	go func() { ended <- server.Serve( listener ) }()
	log.Printf( "print helper %s on %s for %s" , version , address , found.Closet )
	if show { go openSite( found.Closet ) }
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
	switch {
	// Another copy of this program: is one running here, and stop.
	case r.Method == http.MethodGet && r.URL.Path == "/health":
		// The closet's page shows whether this runs (print_helper.js).
		if r.Header.Get( "Origin" ) == helper.closet { header.Set( "Access-Control-Allow-Origin" , helper.closet ) }
		answer( w , http.StatusOK , map[string]any{ "version": version } )
	case r.Method == http.MethodPost && r.URL.Path == "/stop":
		if helper.bySecret( r ) == false {
			refuse( w , http.StatusForbidden , "client_refused" , "" )
			return
		}
		answer( w , http.StatusOK , map[string]any{ "stopping": true } )
		helper.stop()
	// The closet's own page, and no other (closet/printer.js).
	case r.Header.Get( "Origin" ) == helper.closet && ( r.URL.Path == "/status" || r.URL.Path == "/print" || r.URL.Path == "/health" ):
		header.Set( "Cache-Control" , "no-store" )
		header.Set( "Access-Control-Allow-Origin" , helper.closet )
		helper.printerRoutes( w , r )
	default:
		refuse( w , http.StatusForbidden , "client_refused" , "" )
	}
}

func ( helper *helper ) printerRoutes( w http.ResponseWriter , r *http.Request ) {
	header := w.Header()
	switch r.Method + " " + r.URL.Path {
	case "OPTIONS /status" , "OPTIONS /print" , "OPTIONS /health":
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
		list = helper.withPaper( list )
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

// paperWait is how long the list waits for printers to say what paper they
// have. One still asking finishes on its own, and is remembered for printing.
const paperWait = 6 * time.Second

// withPaper adds what paper each printer has, as far as they answer in time.
func ( helper *helper ) withPaper( list []printer ) ( out []printer ) {
	out = slices.Clone( list )
	if helper.paper == nil { return }
	type answered struct {
		at    int
		ready []paper
	}
	answers := make( chan answered , len( out ) )
	for at , each := range out {
		go func() { answers <- answered{ at , helper.paper( each.Name ) } }()
	}
	timer := time.NewTimer( paperWait )
	defer timer.Stop()
	for range out {
		select {
		case got := <-answers: out[ got.at ].Paper = got.ready
		case <-timer.C: return
		}
	}
	return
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
