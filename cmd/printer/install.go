package main

import (
	errors "errors"
	fmt "fmt"
	log "log"
	http "net/http"
	os "os"
	filepath "path/filepath"
	runtime "runtime"
	strings "strings"
	time "time"
)

// program is the installed copy.
func program( folder string ) ( path string ) {
	path = filepath.Join( folder , "printer" )
	if runtime.GOOS == "windows" { path += ".exe" }
	return
}

// install copies this program to folder, and starts it now and at each login.
func install( folder string , addresses []string ) ( err error ) {
	closets := []string{}
	for _ , each := range addresses {
		var origin string
		if origin , err = closetOrigin( each ); err != nil { return }
		closets = append( closets , origin )
	}
	if len( closets ) == 0 {
		err = errors.New( "which closet? give its address, like https://closet.example.org" )
		return
	}
	self , err := os.Executable()
	if err != nil { return }
	if err = stopRunning( folder ); err != nil { return }
	if err = replace( self , program( folder ) ); err != nil { return }
	if runtime.GOOS == "windows" {
		// What prints on Windows (send_windows.go).
		if err = replace( filepath.Join( filepath.Dir( self ) , "SumatraPDF.exe" ) , filepath.Join( folder , "SumatraPDF.exe" ) ); err != nil { return }
	}
	if err = writeSettings( folder , closets ); err != nil { return }
	if err = startAtLogin( folder ); err != nil { return }
	for range 50 {
		if running() {
			log.Printf( "installed %s in %s for %s" , version , folder , strings.Join( closets , ", " ) )
			return
		}
		time.Sleep( 200 * time.Millisecond )
	}
	err = errors.New( "it is installed, but did not start" )
	return
}

func uninstall( folder string ) ( err error ) {
	err = errors.Join( notAtLogin() , stopRunning( folder ) )
	if err != nil { return }
	log.Print( "uninstalled" )
	// The log is still open, and Windows keeps a file that is.
	for _ , path := range []string{ settingsPath( folder ) , program( folder ) , filepath.Join( folder , "SumatraPDF.exe" ) } {
		if gone := os.Remove( path ); gone != nil && errors.Is( gone , os.ErrNotExist ) == false { err = errors.Join( err , gone ) }
	}
	return
}

// replace copies a file over another, never leaving half of one.
func replace( from string , to string ) ( err error ) {
	if from == to { return }
	content , err := os.ReadFile( from )
	if err != nil { return }
	if err = os.WriteFile( to + ".new" , content , 0o700 ); err != nil { return }
	for range 25 {
		if err = os.Rename( to + ".new" , to ); err == nil { return }
		// Windows holds on to a program for a moment after it ends.
		time.Sleep( 200 * time.Millisecond )
	}
	return
}

// running says whether anything answers at the helper's address.
func running() ( answers bool ) {
	response , err := ( &http.Client{ Timeout: 2 * time.Second } ).Get( "http://" + address + "/" )
	if err != nil { return }
	response.Body.Close()
	answers = true
	return
}

// stopRunning ends the installed copy, and waits until it is gone.
func stopRunning( folder string ) ( err error ) {
	if running() == false { return }
	found , err := readSettings( folder )
	if err != nil {
		err = fmt.Errorf( "another program is using %s" , address )
		return
	}
	request , err := http.NewRequest( http.MethodPost , "http://" + address + "/stop" , nil )
	if err != nil { return }
	request.Header.Set( stopHeader , found.Secret )
	if response , asked := ( &http.Client{ Timeout: 5 * time.Second } ).Do( request ); asked == nil { response.Body.Close() }
	for range 50 {
		if running() == false { return }
		time.Sleep( 200 * time.Millisecond )
	}
	err = fmt.Errorf( "what is running on %s did not stop" , address )
	return
}
