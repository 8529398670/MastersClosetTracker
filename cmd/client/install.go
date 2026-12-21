package main

import (
	bytes "bytes"
	json "encoding/json"
	errors "errors"
	fmt "fmt"
	log "log"
	io "io"
	http "net/http"
	os "os"
	filepath "path/filepath"
	runtime "runtime"
	strings "strings"
	time "time"

)

// program is the installed copy.
func program( folder string ) ( path string ) {
	path = filepath.Join( folder , "closet" )
	if runtime.GOOS == "windows" { path += ".exe" }
	return
}

// install copies this program to folder, for the closet at address, spends
// the install token an admin made on Account on a helper token of its own,
// has the system start it now and keep it running, puts Masters Closet among
// the computer's programs (it opens the closet in the browser), and opens the
// closet.
func install( folder string , arguments []string ) ( err error ) {
	if len( arguments ) != 2 {
		err = errors.New( "give the closet's address and an install token, as the command on its Account page does" )
		return
	}
	closet , err := closetOrigin( arguments[ 0 ] )
	if err != nil { return }
	kept := newSettings( closet )
	// A copy installed over this one gives its token up.
	replaces := ""
	if before , read_err := readSettings( folder ); read_err == nil && before.Closet == closet { replaces = before.Token }
	if kept.Token , err = register( closet , strings.TrimSpace( arguments[ 1 ] ) , replaces ); err != nil { return }
	self_path , err := os.Executable()
	if err != nil { return }
	content , err := os.ReadFile( self_path )
	if err != nil { return }
	// No longer kept running first: the system would start the old copy again.
	if err = errors.Join( notAtLogin() , stopRunning( folder ) ); err != nil { return }
	if same , _ := filepath.EvalSymlinks( self_path ); same != program( folder ) {
		if err = write( program( folder ) , content ); err != nil { return }
	}
	if err = saveSettings( folder , kept ); err != nil { return }
	if err = startAtLogin( folder ); err != nil { return }
	if err = makeLauncher( folder ); err != nil { log.Printf( "the icon: %v" , err ) }
	for range 50 {
		if running() {
			log.Printf( "installed %s in %s for %s" , version , folder , closet )
			// Where the install's command was typed: its last line.
			fmt.Println( "The print helper is installed and running. You can close this window." )
			err = openSite( closet )
			return
		}
		time.Sleep( 200 * time.Millisecond )
	}
	err = errors.New( "it is installed, but did not start" )
	return
}

// register spends an install token on this helper's own token.
func register( closet string , install_token string , replaces string ) ( token string , err error ) {
	name , _ := os.Hostname()
	body , err := json.Marshal( map[string]string{ "name": name , "replaces": replaces } )
	if err != nil { return }
	request , err := http.NewRequest( http.MethodPost , closet + "/api/client/register" , bytes.NewReader( body ) )
	if err != nil { return }
	request.Header.Set( "Content-Type" , "application/json" )
	request.Header.Set( tokenHeader , install_token )
	response , err := ( &http.Client{ Timeout: 30 * time.Second } ).Do( request )
	if err != nil { return }
	defer response.Body.Close()
	if response.StatusCode == http.StatusUnauthorized {
		err = errors.New( "the install token was refused: it works once, for 15 minutes. Make a new command on the closet's Account page" )
		return
	}
	if response.StatusCode != http.StatusOK {
		err = fmt.Errorf( "registering with the closet: %s" , response.Status )
		return
	}
	var reply struct {
		Token string `json:"token"`
	}
	if err = json.NewDecoder( io.LimitReader( response.Body , 64 << 10 ) ).Decode( &reply ); err != nil { return }
	if reply.Token == "" { err = errors.New( "the closet sent no token" ) }
	token = reply.Token
	return
}

// installedCopy says whether this program is the copy installed in folder.
func installedCopy( folder string ) ( is bool ) {
	running , err := os.Executable()
	if err != nil { return }
	if same , _ := filepath.EvalSymlinks( running ); same != "" { running = same }
	installed , _ := filepath.EvalSymlinks( program( folder ) )
	is = installed == running
	return
}

// adoptable says whether this is the account's own installed copy, not one
// being tried out: only that is handed to the system to keep running.
func adoptable( folder string ) ( is bool ) {
	usual , err := dataFolder()
	is = err == nil && version != "dev" && folder == usual && installedCopy( folder )
	return
}

// uninstall removes it and its settings.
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
	response , err := ( &http.Client{ Timeout: 2 * time.Second } ).Get( self + "/health" )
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

// openSite opens the closet in the browser. The closet's pages print through
// this program.
func openSite( closet string ) ( err error ) {
	err = openBrowser( closet )
	if err != nil { log.Printf( "open: %v" , err ) }
	return
}

// openCloset opens the installed copy's closet, and starts the helper when it
// is not running.
func openCloset( folder string ) ( err error ) {
	found , err := readSettings( folder )
	if err != nil { return }
	if running() == false {
		if failed := startAtLogin( folder ); failed != nil { log.Printf( "start: %v" , failed ) }
	}
	err = openSite( found.Closet )
	return
}
