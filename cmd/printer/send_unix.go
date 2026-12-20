//go:build !windows

package main

import (
	fmt "fmt"
	exec "os/exec"
	strings "strings"
)

func hideWindow( *exec.Cmd ) {}

// printers are the names of this computer's printers.
func printers() ( names []string , err error ) {
	output , err := run( "lpstat" , "-e" )
	if err != nil { return }
	names = strings.Fields( string( output ) )
	return
}

// Other paper than the ticket's is named, and the page is already its size.
func send( printer string , speed int , on paper , content []byte ) ( err error ) {
	// A ticket that is stuck must not hold up the next one.
	_ , _ = run( "cancel" , "-a" , printer )
	fit := "fit-to-page"
	if on.Name != "" { fit = "media=" + on.Name }
	err = asFile( content , func( path string ) ( err error ) {
		_ , err = run( "lp" , "-d" , printer , "-o" , fmt.Sprintf( "PrintSpeed=%d" , speed ) , "-o" , fit , path )
		return
	} )
	return
}
