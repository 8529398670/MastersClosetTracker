package main

import (
	bytes "bytes"
	json "encoding/json"
	errors "errors"
	fmt "fmt"
	log "log"
	http "net/http"
	os "os"
	filepath "path/filepath"
	runtime "runtime"
	time "time"
)

// program is the installed copy.
func program( folder string ) ( path string ) {
	path = filepath.Join( folder , "closet" )
	if runtime.GOOS == "windows" { path += ".exe" }
	return
}

// install copies this program to folder, starts it now and at each login,
// puts Masters Closet among the computer's programs, and opens it.
func install( folder string , addresses []string ) ( err error ) {
	if len( addresses ) > 1 {
		err = errors.New( "one closet only: give its address, like https://closet.example.org" )
		return
	}
	given := ""
	if len( addresses ) == 1 { given = addresses[ 0 ] }
	self_path , err := os.Executable()
	if err != nil { return }
	given , token , err := installFor( self_path , given )
	if err != nil { return }
	closet , err := closetOrigin( given )
	if err != nil { return }
	if err = stopRunning( folder ); err != nil { return }
	if err = replace( self_path , program( folder ) ); err != nil { return }
	if err = saveSettings( folder , newSettings( folder , closet ) ); err != nil { return }
	// Signed in already, as whoever downloaded it. Without that, the closet's
	// page asks for a sign-in link as in any browser.
	if token != "" {
		if failed := enroll( folder , closet , token ); failed != nil { log.Printf( "sign-in: %v" , failed ) }
	}
	if err = startAtLogin( folder ); err != nil { return }
	if err = makeLauncher( folder ); err != nil { log.Printf( "the icon: %v" , err ) }
	for range 50 {
		if running() {
			log.Printf( "installed %s in %s for %s" , version , folder , closet )
			err = openCloset( folder )
			return
		}
		time.Sleep( 200 * time.Millisecond )
	}
	err = errors.New( "it is installed, but did not start" )
	return
}

// installFor is the closet to install for: the address given, else the one
// in client.json beside this program, which a download from the closet has,
// with the one-time token that signs this laptop in.
func installFor( self_path string , given string ) ( closet string , token string , err error ) {
	closet = given
	if closet != "" { return }
	content , err := os.ReadFile( filepath.Join( filepath.Dir( self_path ) , "client.json" ) )
	if err != nil {
		err = errors.New( "which closet? give its address, like https://closet.example.org" )
		return
	}
	var found struct {
		Closet string `json:"closet"`
		Enroll string `json:"enroll"`
	}
	if err = json.Unmarshal( content , &found ); err != nil { return }
	closet , token = found.Closet , found.Enroll
	return
}

// uninstall removes it and everything it kept: the pages, the sign-in and
// the closet's records on this laptop.
func uninstall( folder string ) ( err error ) {
	err = errors.Join( notAtLogin() , stopRunning( folder ) , removeLauncher() )
	if err != nil { return }
	log.Print( "uninstalled" )
	entries , err := os.ReadDir( folder )
	if err != nil { return }
	for _ , entry := range entries {
		// The log is still open, and Windows keeps a file that is.
		if entry.Name() == "client.log" { continue }
		path := filepath.Join( folder , entry.Name() )
		var gone error
		for range 25 {
			if gone = os.RemoveAll( path ); gone == nil { break }
			// As in replace.
			time.Sleep( 200 * time.Millisecond )
		}
		err = errors.Join( err , gone )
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

// running says whether anything answers at the client's address.
func running() ( answers bool ) {
	response , err := ( &http.Client{ Timeout: 2 * time.Second } ).Get( self + "/pair.js" )
	if err != nil { return }
	response.Body.Close()
	answers = true
	return
}

// ask posts to the running copy, with the secret.
func ask( folder string , path string , timeout time.Duration ) ( reply map[string]any , err error ) {
	found , err := readSettings( folder )
	if err != nil { return }
	request , err := http.NewRequest( http.MethodPost , self + path , bytes.NewReader( nil ) )
	if err != nil { return }
	request.Header.Set( secretHeader , found.Secret )
	response , err := ( &http.Client{ Timeout: timeout } ).Do( request )
	if err != nil { return }
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		err = fmt.Errorf( "%s: %s" , path , response.Status )
		return
	}
	err = json.NewDecoder( response.Body ).Decode( &reply )
	return
}

// stopRunning ends the installed copy, and waits until it is gone.
func stopRunning( folder string ) ( err error ) {
	if running() == false { return }
	if _ , err = ask( folder , "/stop" , 5 * time.Second ); err != nil {
		err = fmt.Errorf( "another program is using %s: %w" , address , err )
		return
	}
	for range 50 {
		if running() == false { return }
		time.Sleep( 200 * time.Millisecond )
	}
	err = fmt.Errorf( "what is running on %s did not stop" , address )
	return
}

// openCloset opens the closet in the browser, connected to the running copy.
func openCloset( folder string ) ( err error ) {
	reply , err := ask( folder , "/local/pair-code" , 5 * time.Second )
	if err != nil { return }
	code , _ := reply[ "code" ].( string )
	err = openBrowser( self + "/pair#" + code )
	return
}
