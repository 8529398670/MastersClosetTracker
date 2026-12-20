// Command site is the closet's public website: the calendar, a family's QR
// code kept on their own phone, and the form for signing up or changing their
// details (PLAN.md, "The public website").
//
// It has no database and no accounts, and it cannot reach the closet app. What
// a family types stays on their phone, encrypted inside the QR code they show
// at the desk. All this server does is hand out files, and give a phone back
// its own code as a cookie (keep.go).
//
// Its settings are the website section of config.yaml. docker/run_site.sh reads
// and checks them, and passes them here, so this container never has that file.
//
//	site [-listen 127.0.0.1:8070] [-calendar URL] [-ical URL] [-key KEY]   run it
//	site [-listen 127.0.0.1:8070] health                                   the container's healthcheck
package main

import (
	context "context"
	errors "errors"
	flag "flag"
	log "log"
	http "net/http"
	os "os"
	signal "os/signal"
	syscall "syscall"
	time "time"
)

// Settings is what the website section of config.yaml says. Nothing in it is
// secret.
type Settings struct {
	// Calendar is the address of the calendar shown on the first page.
	Calendar string
	// ICal is where /ical sends people. Empty makes it a 404.
	ICal string
	// Key is the website key, from the closet app's Closet settings screen.
	// Without it there is no form.
	Key string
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
	var settings Settings
	flag.StringVar( &settings.Calendar , "calendar" , "" , "the calendar's address" )
	flag.StringVar( &settings.ICal , "ical" , "" , "where /ical leads" )
	flag.StringVar( &settings.Key , "key" , "" , "the website key" )
	listen := flag.String( "listen" , "127.0.0.1:8070" , "the address to listen on" )
	root := flag.String( "root" , "." , "the folder that holds site/, static/ and config/" )
	flag.Parse()
	var err error
	if flag.Arg( 0 ) == "health" {
		err = health( *listen )
	} else {
		err = run( settings , *root , *listen )
	}
	if err != nil { log.Fatalf( "[fatal] %v" , err ) }
}
