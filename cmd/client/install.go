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
	regexp "regexp"
	runtime "runtime"
	time "time"

	clientstamp "github.com/8529398670/MastersClosetTracker/server/clientstamp"
)

// program is the installed copy.
func program( folder string ) ( path string ) {
	path = filepath.Join( folder , "closet" )
	if runtime.GOOS == "windows" { path += ".exe" }
	return
}

// install copies this program to folder, starts it now and at each login,
// puts Masters Closet among the computer's programs, and opens it.
func install( folder string , args []string ) ( err error ) {
	addresses , key , err := installArgs( args )
	if err != nil { return }
	if len( addresses ) > 1 {
		err = errors.New( "one closet only: give its address, like https://closet.example.org" )
		return
	}
	given := ""
	if len( addresses ) == 1 { given = addresses[ 0 ] }
	self_path , err := os.Executable()
	if err != nil { return }
	file , err := os.ReadFile( self_path )
	if err != nil { return }
	// A copy fetched with the Account screen's command carries its closet and
	// a token. The installed copy is the program without them.
	bare , stamp , stamped := clientstamp.Split( file )
	if given == "" { given = stamp.Closet }
	if given == "" {
		err = errors.New( "which closet? give its address, like https://closet.example.org" )
		return
	}
	closet , err := closetOrigin( given )
	if err != nil { return }
	if err = stopRunning( folder ); err != nil { return }
	if same , _ := filepath.EvalSymlinks( self_path ); same != program( folder ) {
		if err = write( program( folder ) , bare ); err != nil { return }
	}
	made := newSettings( folder , closet )
	// It signs in once the browser gives the PIN (pin.go). Without a token,
	// the closet's page asks for a sign-in link as in any browser.
	if stamped && stamp.Closet == closet { made.Enroll = stamp.Enroll }
	if err = saveSettings( folder , made ); err != nil { return }
	if err = startAtLogin( folder ); err != nil { return }
	if err = makeLauncher( folder ); err != nil { log.Printf( "the icon: %v" , err ) }
	for range 50 {
		if running() {
			log.Printf( "installed %s in %s for %s" , version , folder , closet )
			err = openCloset( folder , key )
			return
		}
		time.Sleep( 200 * time.Millisecond )
	}
	err = errors.New( "it is installed, but did not start" )
	return
}

// closetKey is the closet key's form (static/js/closet/docs_crypto.js,
// makeToken): it goes into an address as it is.
var closetKey = regexp.MustCompile( `^e2eedb-ck\.[A-Za-z0-9_-]+$` )

// installArgs splits install's arguments: the closet's address, if given, and
// the closet key the Account screen's command carries when the closet was
// unlocked there.
func installArgs( args []string ) ( addresses []string , key string , err error ) {
	for at := 0; at < len( args ); at++ {
		if args[ at ] != "--key" {
			addresses = append( addresses , args[ at ] )
			continue
		}
		if at + 1 >= len( args ) || closetKey.MatchString( args[ at + 1 ] ) == false {
			err = errors.New( "--key needs the closet key" )
			return
		}
		at++
		key = args[ at ]
	}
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

// write puts content in place of a file, never leaving half of one. The file
// may be the program that is running: on Windows, only after it ended.
func write( to string , content []byte ) ( err error ) {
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
// A closet key goes after the code, in the part of the address a browser
// never sends: the pages pass it on to the closet's own (closet/link.js), and
// nothing here keeps it.
func openCloset( folder string , key string ) ( err error ) {
	reply , err := ask( folder , "/local/pair-code" , 5 * time.Second )
	if err != nil { return }
	code , _ := reply[ "code" ].( string )
	address := self + "/pair#" + code
	if key != "" { address += "&k=" + key }
	err = openBrowser( address )
	return
}
