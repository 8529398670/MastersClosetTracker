//go:build !windows

package main

import (
	bytes "bytes"
	context "context"
	fmt "fmt"
	exec "os/exec"
)

// run answers what the command printed, in the error when it fails.
func run( command string , arguments ...string ) ( output []byte , err error ) {
	ctx , cancel := context.WithTimeout( context.Background() , sendWait )
	defer cancel()
	running := exec.CommandContext( ctx , command , arguments... )
	output , err = running.CombinedOutput()
	output = bytes.TrimSpace( output )
	if ctx.Err() != nil { err = ctx.Err() }
	if err != nil { err = fmt.Errorf( "%w %s" , err , output ) }
	return
}
