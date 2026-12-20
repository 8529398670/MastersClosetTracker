package main

import (
	bytes "bytes"
	context "context"
	fmt "fmt"
	os "os"
	exec "os/exec"
	time "time"
)

// sendWait is how long the system's print command may take.
const sendWait = 45 * time.Second

// asFile keeps content in a file only while use runs: the print commands take
// a path.
func asFile( content []byte , use func( path string ) error ) ( err error ) {
	file , err := os.CreateTemp( "" , "closet-ticket-*.pdf" )
	if err != nil { return }
	defer os.Remove( file.Name() )
	_ , err = file.Write( content )
	if closed := file.Close(); err == nil { err = closed }
	if err == nil { err = use( file.Name() ) }
	return
}

// run answers what the command printed, in the error when it fails.
func run( command string , arguments ...string ) ( output []byte , err error ) {
	ctx , cancel := context.WithTimeout( context.Background() , sendWait )
	defer cancel()
	running := exec.CommandContext( ctx , command , arguments... )
	hideWindow( running )
	output , err = running.CombinedOutput()
	output = bytes.TrimSpace( output )
	if ctx.Err() != nil { err = ctx.Err() }
	if err != nil { err = fmt.Errorf( "%w %s" , err , output ) }
	return
}
