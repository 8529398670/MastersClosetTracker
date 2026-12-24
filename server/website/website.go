// Package website is the one thing the public website (site/) can ask of this
// app: what a family's link holds, and to keep what they changed. It listens on
// a unix socket that only the website's container shares, never on the app's
// port, so the website reaches nothing else of the app.
//
//	GET  /links/<id>   { card , edit }
//	POST /links/<id>   { edit }
//	GET  /look         { look }
//
// A link's are sealed (models/family_link.go). The look is that of the QR codes.
// There is no password: whoever has the id has the link, and the website is the
// only one who can ask.
package website

import (
	context "context"
	json "encoding/json"
	errors "errors"
	fmt "fmt"
	log "log"
	net "net"
	http "net/http"
	os "os"
	regexp "regexp"
	time "time"

	db "github.com/8529398670/MastersClosetTracker/server/db"
	models "github.com/8529398670/MastersClosetTracker/server/models"
)

// Topic is what unlocked laptops hear when a family changed something.
const Topic = "closet_links"

var (
	validID   = regexp.MustCompile( `^[0-9a-f]{32}$` )
	validEdit = regexp.MustCompile( `^[A-Za-z0-9_-]*$` )
)

type linkReply struct {
	Card string `json:"card"`
	Edit string `json:"edit"`
}

// Handler answers the website. tell: says that a family changed something.
func Handler( store *db.Store , tell func( string ) ) ( handler http.Handler ) {
	mux := http.NewServeMux()
	answer := func( w http.ResponseWriter , status int , reply any ) {
		w.Header().Set( "Content-Type" , "application/json" )
		w.WriteHeader( status )
		json.NewEncoder( w ).Encode( reply )
	}
	refuse := func( w http.ResponseWriter , err error ) {
		if errors.Is( err , models.ErrFamilyLinkNotFound ) {
			answer( w , http.StatusNotFound , map[string]string{ "error": "no such link" } )
			return
		}
		log.Printf( "[website] %v" , err )
		answer( w , http.StatusInternalServerError , map[string]string{ "error": "failed" } )
	}
	mux.HandleFunc( "GET /links/{id}" , func( w http.ResponseWriter , r *http.Request ) {
		id := r.PathValue( "id" )
		if validID.MatchString( id ) == false {
			refuse( w , models.ErrFamilyLinkNotFound )
			return
		}
		link , err := models.GetFamilyLink( store , id )
		if err != nil {
			refuse( w , err )
			return
		}
		answer( w , http.StatusOK , linkReply{ Card: link.Card , Edit: link.Edit } )
	} )
	mux.HandleFunc( "GET /look" , func( w http.ResponseWriter , r *http.Request ) {
		look , err := models.PassLook( store )
		if err != nil {
			refuse( w , err )
			return
		}
		answer( w , http.StatusOK , map[string]string{ "look": look } )
	} )
	mux.HandleFunc( "POST /links/{id}" , func( w http.ResponseWriter , r *http.Request ) {
		id := r.PathValue( "id" )
		var sent struct { Edit string `json:"edit"` }
		if json.NewDecoder( http.MaxBytesReader( w , r.Body , models.FamilyLinkMaxBytes + 64 ) ).Decode( &sent ) != nil || len( sent.Edit ) > models.FamilyLinkMaxBytes || validEdit.MatchString( sent.Edit ) == false {
			answer( w , http.StatusBadRequest , map[string]string{ "error": "bad edit" } )
			return
		}
		if validID.MatchString( id ) == false {
			refuse( w , models.ErrFamilyLinkNotFound )
			return
		}
		if err := models.SetFamilyEdit( store , id , sent.Edit , time.Now().UTC() ); err != nil {
			refuse( w , err )
			return
		}
		tell( Topic )
		answer( w , http.StatusOK , map[string]bool{ "ok": true } )
	} )
	handler = mux
	return
}

// Server is the listener. A nil one, with the website switched off, closes
// quietly.
type Server struct {
	http *http.Server
	path string
}

// Listen starts answering on the socket at path. Only the user this runs as
// can open it, which is the website's too: both images have uid 10001.
func Listen( path string , store *db.Store , tell func( string ) ) ( server *Server , err error ) {
	if path == "" { return }
	// The database lock is this process's, so a socket there is a leftover.
	if err = os.Remove( path ); err != nil && errors.Is( err , os.ErrNotExist ) == false { return }
	listener , err := net.Listen( "unix" , path )
	if err != nil {
		err = fmt.Errorf( "could not listen for the website on %s: %w" , path , err )
		return
	}
	if err = os.Chmod( path , 0o600 ); err != nil {
		listener.Close()
		return
	}
	server = &Server{ path: path , http: &http.Server{
		Handler:           Handler( store , tell ),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      10 * time.Second,
		IdleTimeout:       60 * time.Second,
	} }
	go func() {
		if serve_err := server.http.Serve( listener ); errors.Is( serve_err , http.ErrServerClosed ) == false { log.Printf( "[website] %v" , serve_err ) }
	}()
	return
}

// Close lets requests finish: the database closes after it.
func ( server *Server ) Close() {
	if server == nil { return }
	waited , cancel := context.WithTimeout( context.Background() , 5 * time.Second )
	defer cancel()
	server.http.Shutdown( waited )
}
