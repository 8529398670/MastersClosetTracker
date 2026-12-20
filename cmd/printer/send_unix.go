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

func send( printer string , speed int , content []byte ) ( err error ) {
	// A ticket that is stuck must not hold up the next one.
	_ , _ = run( "cancel" , "-a" , printer )
	err = asFile( content , func( path string ) ( err error ) {
		_ , err = run( "lp" , "-d" , printer , "-o" , fmt.Sprintf( "PrintSpeed=%d" , speed ) , "-o" , "fit-to-page" , path )
		return
	} )
	return
}
