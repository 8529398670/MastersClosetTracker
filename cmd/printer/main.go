// The print helper: a small program on each laptop that prints the closet's
// tickets. README.md says how it is built and installed.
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

// version is stamped in by scripts/build_printer.sh.
var version = "dev"

const usage = `usage: printer <command>

  install <address>...   install it for the closets at these addresses
  uninstall              remove it
  serve                  run it here (the default)
  version                say which build this is
`

func main() {
	command , rest := "serve" , []string{}
	if len( os.Args ) > 1 { command , rest = os.Args[ 1 ] , os.Args[ 2: ] }
	if command == "version" {
		fmt.Printf( "Masters Closet printer %s (%s/%s)\n" , version , runtime.GOOS , runtime.GOARCH )
		return
	}
	folder , err := dataFolder()
	if err == nil {
		defer openLog( folder ).Close()
		switch command {
		case "serve": err = serve( folder )
		case "install": err = install( folder , rest )
		case "uninstall": err = uninstall( folder )
		default:
			fmt.Fprint( os.Stderr , usage )
			err = errors.New( "unknown command" )
		}
	}
	if err != nil {
		log.Printf( "%s: %v" , command , err )
		os.Exit( 1 )
	}
}

// dataFolder is where the installed copy, its settings and its log are.
func dataFolder() ( folder string , err error ) {
	// Windows keeps programs of one account under Local, not Roaming.
	find := os.UserConfigDir
	if runtime.GOOS == "windows" { find = os.UserCacheDir }
	if folder , err = find(); err != nil { return }
	folder = filepath.Join( folder , "MastersClosetPrinter" )
	err = os.MkdirAll( folder , 0o700 )
	return
}

// openLog also writes the log to printer.log: started at login, there is no
// window to read it in. It starts over once it is a megabyte.
func openLog( folder string ) ( file *os.File ) {
	path := filepath.Join( folder , "printer.log" )
	flags := os.O_CREATE | os.O_WRONLY | os.O_APPEND
	if info , err := os.Stat( path ); err == nil && info.Size() > 1 << 20 { flags |= os.O_TRUNC }
	file , err := os.OpenFile( path , flags , 0o600 )
	if err != nil { return }
	// The file first: a program without a window cannot write to Stderr, and
	// MultiWriter stops at the first that fails.
	log.SetOutput( io.MultiWriter( file , os.Stderr ) )
	return
}
