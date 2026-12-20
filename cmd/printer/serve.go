package main

import (
	context "context"
	subtle "crypto/subtle"
	json "encoding/json"
	errors "errors"
	log "log"
	http "net/http"
	slices "slices"
	strings "strings"
	sync "sync"
	time "time"

	ticket "github.com/8529398670/MastersClosetTracker/cmd/printer/ticket"
)

// The page has this address in static/js/closet/printer.js, and the app in its
// security policy (server/middleware).
const address = "127.0.0.1:5961"

const (
	maxBody = 1 << 20
	// A mistyped number of guests must not empty the roll.
	maxTickets = 60
	stopHeader = "X-Printer-Secret"
)

type helper struct {
	settings settings
	stop     func()
	// One ticket at a time.
	printing sync.Mutex
	printers func() ( []string , error )
	loaded   func( printer string ) []paper
	send     func( printer string , speed int , on paper , content []byte ) error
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

func serve( folder string ) ( err error ) {
	found , err := readSettings( folder )
	if err != nil { return }
	ctx , stop := context.WithCancel( context.Background() )
	defer stop()
	handler := &helper{ settings: found , stop: stop , printers: printers , loaded: loaded , send: send }
	server := &http.Server{ Addr: address , Handler: handler , ReadTimeout: 10 * time.Second , IdleTimeout: time.Minute , MaxHeaderBytes: 16 << 10 }
	ended := make( chan error , 1 )
	go func() { ended <- server.ListenAndServe() }()
	log.Printf( "printer %s on %s for %s" , version , address , strings.Join( found.Closets , ", " ) )
	select {
	case err = <-ended:
	case <-ctx.Done():
		// A ticket being printed is finished first.
		closing , cancel := context.WithTimeout( context.Background() , sendWait )
		defer cancel()
		err = server.Shutdown( closing )
	}
	return
}

func ( helper *helper ) ServeHTTP( w http.ResponseWriter , r *http.Request ) {
	header := w.Header()
	header.Set( "Cache-Control" , "no-store" )
	header.Set( "X-Content-Type-Options" , "nosniff" )
	header.Set( "Vary" , "Origin" )
	// Another name that leads here is a page trying to look like this
	// computer's own (DNS rebinding).
	if r.Host != address {
		refuse( w , http.StatusForbidden , "printer_refused" , "" )
		return
	}
	if r.URL.Path == "/stop" && r.Method == http.MethodPost {
		secret := r.Header.Get( stopHeader )
		if helper.settings.Secret == "" || subtle.ConstantTimeCompare( []byte( secret ) , []byte( helper.settings.Secret ) ) != 1 {
			refuse( w , http.StatusForbidden , "printer_refused" , "" )
			return
		}
		answer( w , http.StatusOK , map[string]any{ "stopping": true } )
		helper.stop()
		return
	}
	origin := r.Header.Get( "Origin" )
	if slices.Contains( helper.settings.Closets , origin ) == false {
		if origin != "" { log.Printf( "refused %s" , origin ) }
		refuse( w , http.StatusForbidden , "printer_refused" , "" )
		return
	}
	header.Set( "Access-Control-Allow-Origin" , origin )
	switch r.Method + " " + r.URL.Path {
	case "OPTIONS /status" , "OPTIONS /print":
		header.Set( "Access-Control-Allow-Methods" , "GET, POST" )
		header.Set( "Access-Control-Allow-Headers" , "Content-Type" )
		// Some browsers ask this before a page may reach this computer.
		if r.Header.Get( "Access-Control-Request-Private-Network" ) != "" { header.Set( "Access-Control-Allow-Private-Network" , "true" ) }
		w.WriteHeader( http.StatusNoContent )
	case "GET /status":
		names , err := helper.printers()
		if err != nil {
			log.Printf( "printers: %v" , err )
			refuse( w , http.StatusInternalServerError , "printer_failed" , err.Error() )
			return
		}
		answer( w , http.StatusOK , map[string]any{ "version": version , "printers": append( []string{} , names... ) } )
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
	names , err := helper.printers()
	if err == nil && slices.Contains( names , asked.Printer ) == false {
		log.Printf( "no printer %q" , asked.Printer )
		refuse( w , http.StatusConflict , "printer_unknown" , "" )
		return
	}
	var content []byte
	var on paper
	if err == nil {
		on = choose( helper.loaded( asked.Printer ) , asked.Width , asked.Height )
		content , err = ticket.Render( asked.Width , asked.Height , on.Width , on.Height , asked.Tickets )
	}
	if err == nil { err = helper.send( asked.Printer , asked.Speed , on , content ) }
	if err != nil {
		log.Printf( "print: %v" , err )
		refuse( w , http.StatusInternalServerError , "printer_failed" , err.Error() )
		return
	}
	log.Printf( "printed %d on %q, paper %gx%g" , len( asked.Tickets ) , asked.Printer , on.Width , on.Height )
	answer( w , http.StatusOK , map[string]any{ "printed": len( asked.Tickets ) } )
}

func answer( w http.ResponseWriter , status int , body map[string]any ) {
	w.Header().Set( "Content-Type" , "application/json" )
	w.WriteHeader( status )
	_ = json.NewEncoder( w ).Encode( body )
}

// refuse answers with a code language.yaml has words for, and what the system
// said, if anything.
func refuse( w http.ResponseWriter , status int , code string , detail string ) {
	answer( w , status , map[string]any{ "error": code , "detail": detail } )
}
