// Command site is the closet's public website: the calendar, a family's QR
// code kept on their own phone, and the form for signing up or changing their
// details (PLAN.md, "The public website").
//
// It has no database and no accounts, and it cannot reach the closet app. What
// a family types stays on their phone, encrypted inside the QR code they show
// at the desk. All this server does is hand out files, and give a phone back
// its own code as a cookie (keep.go).
//
//	site [-config config/site.json] [-listen 127.0.0.1:8070]   run it
//	site -config config/site.json port                         print the port it is published on
//	site health                                                the container's healthcheck
package main

import (
	context "context"
	json "encoding/json"
	errors "errors"
	flag "flag"
	fmt "fmt"
	log "log"
	http "net/http"
	url "net/url"
	os "os"
	signal "os/signal"
	regexp "regexp"
	syscall "syscall"
	time "time"
)

// Settings is config/site.json. Nothing in it is secret.
type Settings struct {
	// Port is where docker/run_site.sh publishes the site on this computer.
	Port int `json:"port"`
	// Calendar is the address of the calendar shown on the first page.
	Calendar string `json:"calendar"`
	// ICal is where /ical sends people. Empty makes it a 404.
	ICal string `json:"ical"`
	// Key is the website key, from the closet app's Closet settings screen.
	// Without it there is no form.
	Key string `json:"key"`
}

var websiteKey = regexp.MustCompile( `^[A-Za-z0-9_-]{87}$` )

func readSettings( path string ) ( settings Settings , err error ) {
	content , err := os.ReadFile( path )
	if err != nil { return }
	if err = json.Unmarshal( content , &settings ); err != nil {
		err = fmt.Errorf( "%s: %w" , path , err )
		return
	}
	switch {
	case settings.Port < 1 || settings.Port > 65535:
		err = fmt.Errorf( "%s: port must be 1-65535" , path )
	case settings.Key != "" && websiteKey.MatchString( settings.Key ) == false:
		err = fmt.Errorf( "%s: key is not a whole website key" , path )
	}
	for name , address := range map[string]string{ "calendar": settings.Calendar , "ical": settings.ICal } {
		parsed , parse_err := url.Parse( address )
		if err == nil && address != "" && ( parse_err != nil || parsed.Scheme != "https" || parsed.Host == "" ) {
			err = fmt.Errorf( "%s: %s must be an https address" , path , name )
		}
	}
	return
}

func health( listen string ) ( err error ) {
	client := http.Client{ Timeout: 2 * time.Second }
	response , err := client.Get( "http://" + listen + "/api/health" )
	if err != nil { return }
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK { err = errors.New( response.Status ) }
	return
}

func run( settings Settings , root string , listen string ) ( err error ) {
	site , err := newSite( settings , root )
	if err != nil { return }
	server := &http.Server{
		Addr:              listen,
		Handler:           site,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       75 * time.Second,
		MaxHeaderBytes:    16 << 10,
	}
	stopped , stop := signal.NotifyContext( context.Background() , os.Interrupt , syscall.SIGTERM )
	defer stop()
	go func() {
		<-stopped.Done()
		waited , cancel := context.WithTimeout( context.Background() , 10 * time.Second )
		defer cancel()
		server.Shutdown( waited )
	}()
	log.Printf( "[start] listening on %s, form %s" , listen , map[bool]string{ true: "on" , false: "off (no website key)" }[ settings.Key != "" ] )
	if err = server.ListenAndServe(); errors.Is( err , http.ErrServerClosed ) { err = nil }
	return
}

func main() {
	config := flag.String( "config" , "config/site.json" , "the settings file" )
	listen := flag.String( "listen" , "127.0.0.1:8070" , "the address to listen on" )
	root := flag.String( "root" , "." , "the folder that holds site/, static/ and config/" )
	flag.Parse()
	var err error
	if flag.Arg( 0 ) == "health" {
		err = health( *listen )
	} else {
		var settings Settings
		if settings , err = readSettings( *config ); err == nil {
			if flag.Arg( 0 ) == "port" {
				fmt.Println( settings.Port )
			} else {
				err = run( settings , *root , *listen )
			}
		}
	}
	if err != nil { log.Fatalf( "[fatal] %v" , err ) }
}
