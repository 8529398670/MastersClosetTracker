// The laptop client: a small program on each closet laptop. It serves the
// closet's pages from this computer (http://127.0.0.1:5961), passes the page's
// calls on to the closet's server with its own sign-in, keeps the newest
// release of the pages for when there is no network, and prints tickets.
// README.md says how it is built and installed.
package main

import (
	errors "errors"
	fmt "fmt"
	io "io"
	log "log"
	os "os"
	filepath "path/filepath"
	runtime "runtime"
)

// version is stamped in by scripts/build_client.sh and the Dockerfile.
var version = "dev"

const usage = `usage: closet <command>

  install [<address>] [--key <closet key>]
                         install it, for the closet at this address or the
                         one written into it, and open it, handing the
                         browser the closet key if given
  open                   open the closet in the browser (the default when it
                         is installed and running)
  uninstall              remove it
  serve                  run it here
  version                say which build this is

  -folder <path> <command>   keep everything in <path>, for trying it out
`

func main() {
	command , rest := "" , []string{}
	if len( os.Args ) > 1 { command , rest = os.Args[ 1 ] , os.Args[ 2: ] }
	if command == "version" {
		fmt.Printf( "Masters Closet client %s (%s/%s)\n" , version , runtime.GOOS , runtime.GOARCH )
		return
	}
	folder , err := dataFolder()
	// -folder <path> first: a copy that keeps its things there, for trying
	// it out without installing.
	if command == "-folder" && len( rest ) >= 1 {
		folder , err = rest[ 0 ] , os.MkdirAll( rest[ 0 ] , 0o700 )
		command , rest = "" , rest[ 1: ]
		if len( rest ) > 0 { command , rest = rest[ 0 ] , rest[ 1: ] }
	}
	if err == nil {
		defer openLog( folder ).Close()
		// Opened from its icon: show the closet, starting it first if it is
		// not running.
		if command == "" {
			command = "open"
			if running() == false { command = "serve-and-open" }
		}
		switch command {
		case "serve": err = serve( folder , false )
		case "serve-and-open": err = serve( folder , true )
		case "open": err = openCloset( folder , "" )
		case "install": err = install( folder , rest )
		case "uninstall": err = uninstall( folder )
		default:
			fmt.Fprint( os.Stderr , usage )
			err = errors.New( "unknown command" )
		}
	}
	// The newer copy starts in its place.
	if errors.Is( err , errUpdated ) { err = relaunch( folder ) }
	if err != nil {
		log.Printf( "%s: %v" , command , err )
		os.Exit( 1 )
	}
}

// dataFolder is where the installed copy, its settings, the kept release, the
// closet's records and its log are.
func dataFolder() ( folder string , err error ) {
	// Windows keeps programs of one account under Local, not Roaming.
	find := os.UserConfigDir
	if runtime.GOOS == "windows" { find = os.UserCacheDir }
	if folder , err = find(); err != nil { return }
	folder = filepath.Join( folder , "MastersCloset" )
	err = os.MkdirAll( folder , 0o700 )
	return
}

// openLog also writes the log to client.log: started at login, there is no
// window to read it in. It starts over once it is a megabyte.
func openLog( folder string ) ( file *os.File ) {
	path := filepath.Join( folder , "client.log" )
	flags := os.O_CREATE | os.O_WRONLY | os.O_APPEND
	if info , err := os.Stat( path ); err == nil && info.Size() > 1 << 20 { flags |= os.O_TRUNC }
	file , err := os.OpenFile( path , flags , 0o600 )
	if err != nil { return }
	// The file first: a program without a window cannot write to Stderr, and
	// MultiWriter stops at the first that fails.
	log.SetOutput( io.MultiWriter( file , os.Stderr ) )
	return
}
